// 配るもの（本体の Worker・画面・中身の Worker・計算の Worker の束）に入っている依存と、そのライセンスを確かめ、
// NOTICE の 3章の一覧を作り直す。`bun run licenses`（確かめるだけ）、`bun run licenses --write`（NOTICE を書き直す）。
//
// 依存のつながり（lockfile）からではなく、**実際に束ねた結果**から拾う（SPEC 8.3、T1-11）:
// - 本体の Worker: `wrangler deploy --dry-run`（アップロードしない。ログインも要らない）の esbuild の記録。
// - 画面: Vite のビルドで、束に入ったモジュールの一覧。書体のファイルは、ビルドの出力（dist）から。
// - 中身の Worker（packages/content）と計算の Worker（packages/calc）: それぞれの build が残す一覧。
// 見つけたモジュールの置き場から、いちばん近い package.json を読んで、名前・版・ライセンスを出す。
//
// 止める条件（終了コード 1。TO-2、SPEC v08 8.2）:
// - 束に、**許す一覧（BUNDLE_ALLOWED）に無いライセンス**がある（表記なしも）。選べるもの（A OR B）は、許す側が
//   1つあれば通り、一覧と NOTICE には選んだ側を書く。両方（A AND B）は、全部が一覧にあるときだけ通る。
// - 束に、名指しで入れないと決めたもの（BANNED）がある。
// - 束に入らない開発の道具に、開発の一覧（DEV_ALLOWED）にも、名指しの例外（DEV_EXCEPTIONS）にも無いライセンスがある。
// - NOTICE の 3章の一覧が、束から作った一覧と違う（束にあるのに NOTICE に無い部品があれば、名前を出す）。
// - NOTICE に手で書いた「束の中のパッケージがさらに持っているコード」の節を読んだ版（lib/notice-notes.ts の
//   HAND_CHECKED）と、束の中の版が違う。
// - 画面の出力の書体のファイルが、NOTICE の 5章の書体と合わない・OFL.txt が無い・NOTICE に OFL の全文が無い。
//   出力に説明のファイル（.md）がある（G6）。
//
// 結果は `.bundle-check/licenses.tsv` と `.bundle-check/notice-bundled.txt`（git に入れない）。
//
// 法的な助言ではない。外に出す前に、専門家に確かめる（SPEC 8.3）。

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { ROOT } from './lib/files'
import { COPYRIGHT_OVERRIDES, HAND_CHECKED, PACKAGE_NOTES } from './lib/notice-notes'

export interface Pkg {
  name: string
  version: string
  license: string
}

/**
 * 束に入れてよいライセンス（SPDX の名前。大文字小文字は見ない）。**ここに足すときは、仕様設計に知らせる**（テストが
 * この一覧をそのまま見張るので、足すとテストも直すことになる）。コピーレフト（GPL・AGPL・LGPL・MPL・EPL・CDDL・
 * SSPL など）・商用だけ・表記なしは入れない。
 * - Zlib は SPEC 8.2 の一覧に無いが、許諾の形は MIT と同じ種類（pako の「MIT AND Zlib」。TO-2 の仮の決め）。
 * - Unicode の2つは、SPEC 8.2 の「Unicode」（今は束に無い）。
 */
export const BUNDLE_ALLOWED: readonly string[] = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'Zlib',
]

/** 書体のファイルにだけ許すライセンス（コードの束には許さない）。 */
export const FONT_ALLOWED: readonly string[] = ['OFL-1.1']

/**
 * 束に入らない開発の道具に許すライセンス（束の一覧に足して）。コピーレフトは入れない（下の名指しの例外だけ）。
 * - BSD は古い書き方（版の無い BSD）。開発の道具の duck だけ。
 * - CC-BY-4.0 は caniuse-lite（ブラウザーの対応表のデータ。ビルドの道具が読む）。
 */
export const DEV_ALLOWED: readonly string[] = [
  ...BUNDLE_ALLOWED,
  ...FONT_ALLOWED,
  'MIT-0',
  'Unlicense',
  'BlueOak-1.0.0',
  'CC-BY-4.0',
  'BSD',
]

/**
 * 開発の道具の、名指しの例外（名前 → そのライセンス）。束に入らないことを、束の一覧で確かめる（束に入れば、束の
 * 一覧で落ちる）。lightningcss は CSS のビルドの道具（MPL-2.0。T1-11 から開発の道具として入っている）。名前の後に
 * `-` で始まる、OS ごとの部品も同じ扱い。
 */
export const DEV_EXCEPTIONS: Readonly<Record<string, string>> = {
  lightningcss: 'MPL-2.0',
}

/** 開発の道具として入っていてよいか。 */
export function devAllowed(pkg: Pkg): boolean {
  if (isAllowed(pkg.license, DEV_ALLOWED)) return true
  return Object.entries(DEV_EXCEPTIONS).some(
    ([name, license]) => (pkg.name === name || pkg.name.startsWith(`${name}-`)) && pkg.license === license,
  )
}

/**
 * 名指しで、束に入れないもの（SPEC 8.3、T0-1 の 3章）。`@tiptap-pro` は、Tiptap の有料の拡張の置き場（スコープ全体。
 * SPEC v05 T2a-1: 有料の拡張は使わない）。
 */
export const BANNED = [
  'satori',
  '@resvg/resvg-wasm',
  'workers-og',
  'elkjs',
  'sharp',
  '@img/sharp-libvips',
  '@tiptap-pro',
  // Mermaid の取り込みは段3b（SPEC v06 2.4）。Excalidraw の Mermaid の部品は、空の部品（stubs/@excalidraw/mermaid-to-excalidraw）に
  // 差し替えてある。本物の Mermaid が束に入ったら止める（T3a-5）。
  'mermaid',
  // PDF を描く pdf.js は、中身のオリジンの閉じた枠の中だけで動かす（SPEC_files_v02 8.3。TD-3）。本体の束には入れない。
  'pdfjs-dist',
]

/**
 * 中身の Worker の束（packages/content。ページの枠・PDF の枠の中、中身のオリジンだけで動く。SPEC v07 4.1、
 * SPEC_files_v02 8.3）にだけ入れてよいもの。
 * 本体の Worker と画面の束では、BANNED のまま（本体のオリジンで Mermaid を動かさない。v08 の T2b-12）。ELK（elkjs）は、
 * どこにも入れない（v07 4.8 の P6。stubs/elkjs に差し替え、束ねでも抜く）。
 */
export const CONTENT_ONLY = ['mermaid', 'pdfjs-dist']

export type Where = 'worker' | 'web' | 'content' | 'calc'

/** その束に入れてはいけないものか。 */
export function isBannedIn(where: Where, name: string): boolean {
  if (where === 'content' && CONTENT_ONLY.includes(name)) return false
  return isBanned(name)
}

/** 名指しで入れないものか。名前そのもの、`名前-…`、スコープなら `スコープ/…` も含む。 */
export function isBanned(name: string): boolean {
  return BANNED.some(
    (b) =>
      name === b || name.startsWith(`${b}-`) || (!b.includes('/') && b.startsWith('@') && name.startsWith(`${b}/`)),
  )
}

/** package.json の license の欄を、1つの文字にする（古い書き方の配列やオブジェクトも読む）。 */
export function licenseOf(pkg: { license?: unknown; licenses?: unknown }): string {
  const one = (v: unknown): string =>
    typeof v === 'string'
      ? v
      : typeof v === 'object' && v !== null && 'type' in v
        ? String((v as { type: unknown }).type)
        : ''
  if (pkg.license !== undefined) return one(pkg.license).trim()
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map(one).filter(Boolean).join(' OR ')
  return ''
}

// ---- ライセンスの式（SPDX: A OR B、A AND B、かっこ、A WITH 例外）----

type Expr = { leaf: string } | { any: Expr[] } | { all: Expr[] }

/** SPDX の式を読む。AND は OR より強く結びつく。読めない字の並びは、1つの名前として扱う（一覧に無いので通らない）。 */
export function parseLicense(text: string): Expr {
  const tokens = text.match(/\(|\)|[^\s()]+/g) ?? []
  let i = 0
  // 壊れた式（演算子の前後が空、閉じかっこが無い）は、全体を1つの通らない名前にする（レビュー1の軽2）。
  let broken = false
  const isOp = (t: string | undefined, op: string) => t !== undefined && t.toUpperCase() === op
  const primary = (): Expr => {
    if (tokens[i] === '(') {
      i++
      const inner = orExpr()
      if (tokens[i] === ')') i++
      else broken = true
      return inner
    }
    const words: string[] = []
    while (
      i < tokens.length &&
      tokens[i] !== '(' &&
      tokens[i] !== ')' &&
      !isOp(tokens[i], 'OR') &&
      !isOp(tokens[i], 'AND')
    ) {
      words.push(isOp(tokens[i], 'WITH') ? 'WITH' : (tokens[i] as string))
      i++
    }
    if (words.length === 0) broken = true
    return { leaf: words.join(' ') }
  }
  const andExpr = (): Expr => {
    const parts = [primary()]
    while (isOp(tokens[i], 'AND')) {
      i++
      parts.push(primary())
    }
    return parts.length === 1 ? (parts[0] as Expr) : { all: parts }
  }
  const orExpr = (): Expr => {
    const parts = [andExpr()]
    while (isOp(tokens[i], 'OR')) {
      i++
      parts.push(andExpr())
    }
    return parts.length === 1 ? (parts[0] as Expr) : { any: parts }
  }
  const expr = orExpr()
  // 閉じかっこが余るなど、読み残しがあれば、全体を1つの（通らない）名前にする。
  return broken || i < tokens.length ? { leaf: text.trim() } : expr
}

function exprAllowed(expr: Expr, allowed: readonly string[]): boolean {
  if ('leaf' in expr) return expr.leaf !== '' && allowed.some((a) => a.toLowerCase() === expr.leaf.toLowerCase())
  if ('any' in expr) return expr.any.some((e) => exprAllowed(e, allowed))
  return expr.all.every((e) => exprAllowed(e, allowed))
}

function render(expr: Expr, top = true): string {
  if ('leaf' in expr) return expr.leaf
  const parts = 'any' in expr ? expr.any : expr.all
  const text = parts.map((p) => render(p, false)).join('any' in expr ? ' OR ' : ' AND ')
  return top ? text : `(${text})`
}

/**
 * 一覧にあるライセンスか。表記なしは通らない。選べるもの（A OR B）は、通る側が1つあれば通す。両方（A AND B）は、
 * 全部が通るときだけ。
 */
export function isAllowed(license: string, allowed: readonly string[]): boolean {
  if (license.trim() === '') return false
  return exprAllowed(parseLicense(license), allowed)
}

/**
 * 「選べる」ライセンス（A OR B）のうち、当方が選ぶもの（許す側の最初の1つ）。選べないとき・許す側が無いときは、
 * 元の表記のまま。一覧（licenses.tsv）と NOTICE に、選んだ側を書く（T2b-11: JSZip の「MIT か GPL-3.0 以上」は MIT）。
 */
export function chosenLicense(license: string, allowed: readonly string[]): string {
  if (license.trim() === '') return license
  const expr = parseLicense(license)
  if (!('any' in expr)) return license
  const ok = expr.any.find((e) => exprAllowed(e, allowed))
  return ok ? render(ok) : license
}

/** 一覧に書くライセンスの欄: 選べるものは「選んだもの（元の表記から選んだ）」。 */
export function licenseCell(license: string, allowed: readonly string[]): string {
  if (license.trim() === '') return '（表記なし）'
  const chosen = chosenLicense(license, allowed)
  return chosen === license ? license : `${chosen}（${license} から選んだ）`
}

/** 1つの束の、ライセンスと名指しの問題。 */
export function bundleProblems(where: Where, pkgs: Iterable<Pkg>): string[] {
  const problems: string[] = []
  for (const pkg of pkgs) {
    if (!isAllowed(pkg.license, BUNDLE_ALLOWED))
      problems.push(
        `束（${where}）に、許す一覧に無いライセンス: ${pkg.name}@${pkg.version} — ${pkg.license || '表記なし'}`,
      )
    if (isBannedIn(where, pkg.name))
      problems.push(`束（${where}）に、入れないと決めたものがある: ${pkg.name}@${pkg.version}`)
  }
  return problems
}

/** ファイルの置き場から、いちばん近い（名前つきの）package.json を探す。ワークスペースの中は null。 */
export function packageOf(
  file: string,
  read: (path: string) => string | null = readIfExists,
): (Pkg & { dir: string }) | null {
  if (!file.split(sep).includes('node_modules')) return null
  let dir = dirname(file)
  while (dir.split(sep).includes('node_modules')) {
    const raw = read(join(dir, 'package.json'))
    if (raw !== null) {
      try {
        const json = JSON.parse(raw) as { name?: string; version?: string; license?: unknown; licenses?: unknown }
        if (json.name && json.version) return { name: json.name, version: json.version, license: licenseOf(json), dir }
      } catch {
        /* 壊れた package.json は飛ばして、上を探す */
      }
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * package.json に license の欄が無いが、同梱の許諾文でライセンスが分かるもの（名前@版 → ライセンス）。許諾文に、その
 * ライセンスの決まり文句があるときだけ使う（版が変われば、ここに無いので、また止まる）。TP-1: khroma（Mermaid の依存。
 * 同梱の license は MIT。NOTICE の 4章に前から書いてある）。
 */
export const KNOWN_LICENSES: Readonly<Record<string, { license: string; phrase: string }>> = {
  'khroma@2.1.0': { license: 'MIT', phrase: 'Permission is hereby granted, free of charge' },
}

/** license の欄が空のとき、KNOWN_LICENSES と同梱の許諾文から決める。決まらなければ空のまま。 */
export function knownLicense(
  pkg: Pkg,
  dir: string,
  facts: (dir: string) => { licenseFile: string | null } = licenseFacts,
  read: (path: string) => string | null = readIfExists,
): string {
  if (pkg.license !== '') return pkg.license
  const known = KNOWN_LICENSES[`${pkg.name}@${pkg.version}`]
  if (!known) return ''
  const file = facts(dir).licenseFile
  const text = file ? (read(join(dir, file)) ?? '') : ''
  return text.includes(known.phrase) ? known.license : ''
}

function readIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

const key = (p: Pkg) => `${p.name}@${p.version}`

function collect(files: Iterable<string>): {
  pkgs: Map<string, Pkg>
  dirs: Map<string, string>
  own: number
  unknown: string[]
} {
  const pkgs = new Map<string, Pkg>()
  const dirs = new Map<string, string>()
  const unknown: string[] = []
  let own = 0
  for (const file of files) {
    let real = file
    try {
      real = realpathSync(file)
    } catch {
      /* 仮のモジュール（\0 で始まるものなど）は、置き場が無い */
    }
    if (!real.split(sep).includes('node_modules')) {
      own++
      continue
    }
    const pkg = packageOf(real)
    if (pkg) {
      pkgs.set(key(pkg), { name: pkg.name, version: pkg.version, license: knownLicense(pkg, pkg.dir) })
      dirs.set(key(pkg), pkg.dir)
    } else unknown.push(file)
  }
  return { pkgs, dirs, own, unknown }
}

/**
 * パッケージの許諾文のファイルから、著作権の行を拾う（NOTICE に写すため）。Apache-2.0 の NOTICE ファイルがあれば、
 * その中身も返す（Apache-2.0 の 4(d) で、配るときに付ける決まり）。ファイルが無ければ空。
 */
export function licenseFacts(
  dir: string,
  list: (path: string) => string[] = (path) => {
    try {
      return readdirSync(path)
    } catch {
      return []
    }
  },
  read: (path: string) => string | null = readIfExists,
): { licenseFile: string | null; copyright: string[]; notice: string | null } {
  const names = list(dir)
  const licenseFile = names.find((n) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(n)) ?? null
  const text = licenseFile ? (read(join(dir, licenseFile)) ?? '') : ''
  const copyright = [
    ...new Set(
      text
        .split('\n')
        // 「MIT License Copyright (c) 2025 …」のように、行の途中から始まるものも拾う。
        .map((line) => line.trim().replace(/^.*?(?=\bcopyright\b|©)/i, ''))
        // 許諾文の決まり文句（"copyright license to …"、"above copyright notice" など）は除く。
        .filter(
          (line) =>
            /^(copyright\b|©)/i.test(line) &&
            // 次に (c)・©・年・名前が来るものだけ（「copyright, patent, …」「copyright license to …」などを除く）。
            /^(copyright|©)\s+(?!(license|notice|holders?|owner|and|statement|law|rights?|interest|claim)\b)[\p{L}\d(©]/iu.test(
              line,
            ),
        ),
    ),
  ]
  const noticeFile = names.find((n) => /^notice(\.(md|txt))?$/i.test(n))
  const notice = noticeFile ? (read(join(dir, noticeFile)) ?? '').trim() : null
  return { licenseFile, copyright, notice }
}

/**
 * パッケージの NOTICE ファイルの中身を、下書きに写す行にする。**全文**を、行を保って写す（Apache-2.0 の 4(d) は、
 * 配るものに NOTICE の中身を付ける決まり。前は300字で切っていた。直しの一覧の 74）。空の行は空のまま残す。
 */
export function noticeBlock(notice: string): string[] {
  const lines = notice.replace(/\r\n?/g, '\n').trimEnd().split('\n')
  return [
    '      NOTICE file (full text):',
    ...lines.map((line) => (line.trim() === '' ? '' : `        ${line.trimEnd()}`)),
  ]
}

// ---- NOTICE の 3章（束ごとの一覧）----

/** NOTICE の、束ごとの一覧の見出し（この次の行から、一覧の終わり（listEnd）までを作り直す）。 */
export const NOTICE_HEADINGS: Readonly<Record<Where, string>> = {
  worker: 'Worker bundle:',
  web: 'Web bundle:',
  content: 'Content bundle (packages/content):',
  calc: 'Sheet calculation Worker bundle (packages/calc):',
}

export interface EntryFacts {
  copyright: string[]
  licenseFile: string | null
  notice: string | null
  /** package.json の author（許諾文に著作権の行が無いときに書く）。 */
  author: string
}

/** 一覧の1項目（名前・版・選んだライセンス、著作権の行、手で添える文、Apache-2.0 の NOTICE ファイルの全文）。 */
export function entryLines(pkg: Pkg, facts: EntryFacts): string[] {
  const chosen = chosenLicense(pkg.license, BUNDLE_ALLOWED)
  const lines = [`  ${`${pkg.name} ${pkg.version}`.padEnd(46)} ${chosen}`]
  if (chosen !== pkg.license) lines.push(`      (dual-licensed "${pkg.license}"; we use it under ${chosen})`)
  const override = COPYRIGHT_OVERRIDES[`${pkg.name}@${pkg.version}`]
  if (override) lines.push(...override.map((l) => `      ${l}`))
  else if (facts.copyright.length > 0) lines.push(...facts.copyright.map((l) => `      ${l}`))
  else
    lines.push(
      `      (${facts.licenseFile ? `no copyright line in ${facts.licenseFile}` : 'no licence file in the package'}; author in package.json: ${facts.author})`,
    )
  for (const note of PACKAGE_NOTES[pkg.name] ?? []) lines.push(`      ${note}`)
  if (facts.notice) lines.push(...noticeBlock(facts.notice))
  return lines
}

/** 束の一覧（名前の順。同じ名前は版の順）。 */
export function listLines(entries: { pkg: Pkg; facts: EntryFacts }[]): string[] {
  return [...entries]
    .sort(
      (a, b) =>
        a.pkg.name.localeCompare(b.pkg.name) || a.pkg.version.localeCompare(b.pkg.version, 'en', { numeric: true }),
    )
    .flatMap((e) => entryLines(e.pkg, e.facts))
}

/** NOTICE の中で、見出しの行の位置（ちょうど1つでなければ、投げる）。 */
function headingIndex(lines: string[], heading: string): number {
  const at = lines.flatMap((l, i) => (l === heading ? [i] : []))
  if (at.length !== 1) throw new Error(`NOTICE に「${heading}」の行が ${at.length} 個ある（ちょうど1つのはず）`)
  return at[0] as number
}

/**
 * 一覧の終わり（その行の位置）。空の行の次が字下げの無い行（手で書いた文）か、ファイルの終わりなら、そこで終わる。
 * 一覧の中の空の行（Apache-2.0 の NOTICE ファイルの全文の中の空の行）では終わらない。
 */
function listEnd(lines: string[], start: number): number {
  let end = start
  while (end < lines.length) {
    const line = lines[end] as string
    // 字下げの無い、空でない行（空の行を置かずに続けた手書きの文）でも、必ず終わる（レビュー1の軽1）。
    if (line.trim() !== '' && !line.startsWith('  ')) break
    if (line.trim() === '' && !(lines[end + 1] ?? '').startsWith('  ')) break
    end++
  }
  return end
}

/** 見出しの下の一覧（次の、字下げの無い文の前の空の行まで）。 */
export function noticeList(notice: string, heading: string): string[] {
  const lines = notice.split('\n')
  const start = headingIndex(lines, heading) + 1
  const end = listEnd(lines, start)
  return lines.slice(start, end)
}

/** NOTICE の、束ごとの一覧を置き換えた全文。ほかの所（手で書いた節）は、1字も変えない。 */
export function replaceNoticeLists(notice: string, lists: Partial<Record<Where, string[]>>): string {
  let lines = notice.split('\n')
  for (const [where, list] of Object.entries(lists) as [Where, string[]][]) {
    const start = headingIndex(lines, NOTICE_HEADINGS[where]) + 1
    const end = listEnd(lines, start)
    lines = [...lines.slice(0, start), ...list, ...lines.slice(end)]
  }
  return lines.join('\n')
}

/** 束にあるのに、NOTICE のその束の一覧に「名前 版」の行が無いもの。 */
export function missingFromNotice(notice: string, bundles: Partial<Record<Where, Iterable<Pkg>>>): string[] {
  const missing: string[] = []
  for (const [where, pkgs] of Object.entries(bundles) as [Where, Iterable<Pkg>][]) {
    const listed = new Set(
      noticeList(notice, NOTICE_HEADINGS[where]).flatMap((l) => {
        const m = /^ {2}(\S+) (\S+)\s/.exec(l)
        return m ? [`${m[1]}@${m[2]}`] : []
      }),
    )
    for (const p of pkgs) if (!listed.has(`${p.name}@${p.version}`)) missing.push(`${where}: ${p.name}@${p.version}`)
  }
  return missing
}

/** 手で書いた節（HAND_CHECKED）を読んだ版と、束の中の版が合わないもの。 */
export function handCheckedProblems(all: Iterable<Pkg>): string[] {
  const found = new Map<string, Set<string>>()
  for (const p of all) {
    if (!(p.name in HAND_CHECKED)) continue
    const versions = found.get(p.name) ?? new Set<string>()
    versions.add(p.version)
    found.set(p.name, versions)
  }
  const problems: string[] = []
  for (const [name, { versions, section }] of Object.entries(HAND_CHECKED)) {
    const now = [...(found.get(name) ?? [])].sort()
    const read = [...versions].sort()
    if (now.join(',') !== read.join(','))
      problems.push(
        `${name} の束の中の版（${now.join('、') || '無し'}）が、NOTICE の ${section} を手で読んだ版（${read.join('、')}）と違う。節を読み直して、scripts/lib/notice-notes.ts の HAND_CHECKED を直す`,
      )
  }
  return problems
}

// ---- 書体（NOTICE の 5章）----

/** 画面の出力に入ってよい書体のファイルと、NOTICE の 5章の見出し。 */
export const FONT_FILES: readonly { pattern: RegExp; family: string; heading: string; folder?: RegExp }[] = [
  {
    pattern: /^fonts\/v\d+\/inter\/[^/]+\.woff2$/,
    family: 'Inter',
    heading: '5.1 Inter',
    folder: /^fonts\/v\d+\/inter\//,
  },
  {
    pattern: /^fonts\/v\d+\/noto-sans-jp\/[^/]+\.woff2$/,
    family: 'Noto Sans JP',
    heading: '5.2 Noto Sans JP',
    folder: /^fonts\/v\d+\/noto-sans-jp\//,
  },
  {
    pattern: /^fonts\/v\d+\/m-plus-1-code\/[^/]+\.woff2$/,
    family: 'M PLUS 1 Code',
    heading: '5.3 M PLUS 1 Code',
    folder: /^fonts\/v\d+\/m-plus-1-code\//,
  },
  // Excalidraw の書き出しの書体（Excalidraw の束が名指しするので、画面のビルドが /assets/ に写す）。
  { pattern: /^assets\/Assistant-[\w-]+\.woff2$/, family: 'Assistant', heading: '5.4 Assistant' },
]

const FONT_EXT = /\.(woff2?|ttf|otf|eot)$/i
/** OFL 1.1 の全文の、頭と終わりの決まった文（NOTICE と、各書体のフォルダの OFL.txt に要る）。 */
export const OFL_MARKS = [
  'SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007',
  'PERMISSION & CONDITIONS',
  'No Modified Version of the Font Software may use the Reserved Font',
  'TERMINATION',
  'OTHER DEALINGS IN THE FONT SOFTWARE.',
]

/**
 * 画面の出力（dist からの道の一覧）の書体と説明のファイルの問題。書体は FONT_FILES のどれかに当たり、NOTICE に
 * その見出しがあり、自分の所から配る書体はフォルダに OFL.txt があり、NOTICE と OFL.txt に OFL の全文があること。
 * 説明のファイル（.md）は出力に置かない（G6）。
 */
export function fontProblems(
  distFiles: readonly string[],
  notice: string,
  read: (path: string) => string | null,
): string[] {
  const problems: string[] = []
  const used = new Set<(typeof FONT_FILES)[number]>()
  for (const file of distFiles) {
    if (/\.md$/i.test(file)) problems.push(`画面の出力に、説明のファイルがある（配る束に置かない。G6）: ${file}`)
    if (!FONT_EXT.test(file)) continue
    const font = FONT_FILES.find((f) => f.pattern.test(file))
    if (!font) {
      problems.push(`画面の出力に、NOTICE の 5章に無い書体のファイルがある: ${file}`)
      continue
    }
    used.add(font)
  }
  const noticeFlat = notice.replace(/\s+/g, ' ')
  for (const font of used) {
    if (!notice.split('\n').some((l) => l === font.heading || l.startsWith(`${font.heading} (`)))
      problems.push(`NOTICE に書体の節「${font.heading}」が無い`)
    if (!font.folder) continue
    const folders = [
      ...new Set(distFiles.filter((f) => font.folder?.test(f)).map((f) => f.slice(0, f.lastIndexOf('/')))),
    ]
    for (const folder of folders) {
      const ofl = read(`${folder}/OFL.txt`)
      if (ofl === null) problems.push(`${folder} に OFL.txt が無い（${font.family}）`)
      else if (!OFL_MARKS.every((m) => ofl.replace(/\s+/g, ' ').includes(m)))
        problems.push(`${folder}/OFL.txt が、OFL 1.1 の全文でない（${font.family}）`)
    }
  }
  if (used.size > 0 && !OFL_MARKS.every((m) => noticeFlat.includes(m)))
    problems.push('NOTICE に、SIL Open Font License 1.1 の全文が無い')
  return problems
}

async function run(cmd: string[], cwd: string): Promise<{ code: number; output: string }> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, output: out + err }
}

const OUT = join(ROOT, '.bundle-check')

/** 画面の束に入ったモジュールの置き場。Vite を JS から呼び、束ねた結果だけを受け取る（dist は書き換えない）。 */
async function webModules(): Promise<string[]> {
  const webDir = join(ROOT, 'packages', 'web')
  const code = `import { build } from 'vite'
import { writeFileSync } from 'node:fs'
const ids = new Set()
const collect = () => ({ name: 'collect', generateBundle(_o, bundle) { for (const c of Object.values(bundle)) if (c.type === 'chunk') for (const id of Object.keys(c.modules)) ids.add(id) } })
await build({
  logLevel: 'error',
  build: { write: false },
  plugins: [collect()],
  // Web Worker（シートの計算。TS-4）は Vite が別に組むので、そちらにも同じ見張りを付ける（付けないと、Worker の束だけに
  // 入るもの（IronCalc）が、画面の束の一覧から漏れる）。
  worker: { plugins: () => [collect()] },
})
writeFileSync(${JSON.stringify(join(OUT, 'web-modules.json'))}, JSON.stringify([...ids]))
`
  // 画面のパッケージの中で動かす（vite を、そこの依存から読み込むため）。
  const res = await run([process.execPath, '-e', code], webDir)
  if (res.code !== 0) throw new Error(`vite build failed:\n${res.output}`)
  const ids = JSON.parse(readFileSync(join(OUT, 'web-modules.json'), 'utf8')) as string[]
  return ids.map((id) => id.replace(/^\0/, '').split('?')[0]).filter((id) => id.startsWith('/'))
}

/** Worker の束に入ったファイルの置き場。`wrangler deploy --dry-run` の esbuild の記録から。 */
async function workerModules(): Promise<{ files: string[]; bundleBytes: number }> {
  const apiDir = join(ROOT, 'packages', 'api')
  const outdir = join(OUT, 'worker')
  const meta = join(OUT, 'worker-meta.json')
  const res = await run(
    [join(ROOT, 'node_modules', '.bin', 'wrangler'), 'deploy', '--dry-run', '--outdir', outdir, '--metafile', meta],
    apiDir,
  )
  if (res.code !== 0) throw new Error(`wrangler deploy --dry-run failed:\n${res.output}`)
  const json = JSON.parse(readFileSync(meta, 'utf8')) as {
    inputs: Record<string, unknown>
    outputs: Record<string, { bytes: number }>
  }
  const files = Object.keys(json.inputs).map((p) => (p.startsWith('/') ? p : join(apiDir, p)))
  const bundleBytes = Object.entries(json.outputs)
    .filter(([name]) => name.endsWith('.js'))
    .reduce((n, [, o]) => n + o.bytes, 0)
  return { files, bundleBytes }
}

/**
 * 中身の Worker の束に入ったファイルの置き場。packages/content の build.ts（esbuild）が残す一覧から
 * （dist/build-meta.json の inputs。束ねるたびに作り直す）。
 */
async function calcModules(): Promise<string[]> {
  // 計算の Worker の束（packages/calc。TS-2b）。中身は scripts/build-core.ts が1つに包む（wrangler の記録には、包んだ
  // gen/core.js しか出ないので、包む時に残す一覧 gen/build-meta.json を読む。IronCalc の wasm を含む）。
  const calcDir = join(ROOT, 'packages', 'calc')
  const res = await run([process.execPath, join('scripts', 'build-core.ts')], calcDir)
  if (res.code !== 0) throw new Error(`calc build failed:\n${res.output}`)
  const meta = JSON.parse(readFileSync(join(calcDir, 'gen', 'build-meta.json'), 'utf8')) as { inputs: string[] }
  return meta.inputs
}

async function contentModules(): Promise<string[]> {
  const contentDir = join(ROOT, 'packages', 'content')
  const res = await run([process.execPath, 'build.ts'], contentDir)
  if (res.code !== 0) throw new Error(`content build failed:\n${res.output}`)
  const meta = JSON.parse(readFileSync(join(contentDir, 'dist', 'build-meta.json'), 'utf8')) as { inputs: string[] }
  return meta.inputs
}

/** 入っているパッケージが、stubs/ の空の差し替えそのものかどうか（入口のファイルが同じ中身）。 */
function isOurStub(name: string, dir: string): boolean {
  const ours = readIfExists(join(ROOT, 'stubs', name, 'index.js'))
  return ours !== null && ours === readIfExists(join(dir, 'index.js'))
}

/** 空の差し替えになっていたもの（installedPackages が入れる）。 */
const stubs = new Set<string>()

/** 入っている全パッケージ（開発の道具を含む）。 */
function installedPackages(): Map<string, Pkg> {
  const pkgs = new Map<string, Pkg>()
  const visit = (nm: string) => {
    let names: string[]
    try {
      names = readdirSync(nm)
    } catch {
      return
    }
    for (const name of names) {
      if (name.startsWith('.') && name !== '.bun') continue
      const dir = join(nm, name)
      if (name === '.bun') {
        for (const entry of readdirSync(dir)) visit(join(dir, entry, 'node_modules'))
        continue
      }
      if (name.startsWith('@')) {
        for (const sub of readdirSync(dir)) add(join(dir, sub))
        continue
      }
      add(dir)
    }
  }
  const add = (dir: string) => {
    const raw = readIfExists(join(dir, 'package.json'))
    if (raw === null) return
    try {
      const json = JSON.parse(raw) as {
        name?: string
        version?: string
        private?: boolean
        license?: unknown
        licenses?: unknown
      }
      if (!json.name || !json.version) return
      // ワークスペースの自分のパッケージは数えない。
      const real = realpathSync(dir)
      if (!real.split(sep).includes('node_modules')) return
      // 空の差し替え（stubs/sharp）は、当社が書いたもの。中身が stubs/ と同じことを確かめて、数えない。
      if (json.private === true && isOurStub(json.name, dir)) {
        stubs.add(json.name)
        return
      }
      const found = { name: json.name, version: json.version, license: licenseOf(json) }
      pkgs.set(`${json.name}@${json.version}`, { ...found, license: knownLicense(found, dir) })
    } catch {
      /* 読めないものは飛ばす */
    }
  }
  visit(join(ROOT, 'node_modules'))
  return pkgs
}

/** dist の下のファイルを、dist からの道で返す。 */
function distFiles(dir: string, base = dir): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) out.push(...distFiles(abs, base))
    else out.push(relative(base, abs).split(sep).join('/'))
  }
  return out
}

/** 束の1項目の、NOTICE に書く材料。 */
function factsOf(dir: string): EntryFacts {
  const facts = licenseFacts(dir)
  const json = JSON.parse(readIfExists(join(dir, 'package.json')) ?? '{}') as { author?: string | { name?: string } }
  const author = typeof json.author === 'string' ? json.author : (json.author?.name ?? 'not stated')
  return { ...facts, author: author.replace(/\s*<[^>]*>/, '') }
}

if (import.meta.main) {
  const write = process.argv.includes('--write')
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })

  // 画面を先にビルドする（Worker の設定が、画面の dist を静的ファイルとして指しているため）。
  const built = await run([process.execPath, 'run', '--silent', 'build'], join(ROOT, 'packages', 'web'))
  if (built.code !== 0) {
    console.error(built.output)
    process.exit(1)
  }

  const worker = await workerModules()
  const web = await webModules()
  const content = await contentModules()
  const calc = await calcModules()
  const bundles = {
    worker: collect(worker.files),
    web: collect(web),
    content: collect(content),
    calc: collect(calc),
  } satisfies Record<Where, ReturnType<typeof collect>>
  const wheres = Object.keys(bundles) as Where[]
  const inAnyBundle = (p: Pkg) => wheres.some((w) => bundles[w].pkgs.has(key(p)))
  const installed = installedPackages()

  const rows: string[] = ['どこ\t名前\t版\tライセンス']
  const problems: string[] = []
  for (const where of wheres) {
    const found = bundles[where]
    for (const pkg of [...found.pkgs.values()].sort((a, b) => a.name.localeCompare(b.name)))
      rows.push(`${where}\t${pkg.name}\t${pkg.version}\t${licenseCell(pkg.license, BUNDLE_ALLOWED)}`)
    problems.push(...bundleProblems(where, found.pkgs.values()))
    for (const file of found.unknown)
      problems.push(`束（${where}）に、出どころの分からないファイルがある: ${relative(ROOT, file)}`)
  }
  const devNotes: string[] = []
  for (const pkg of [...installed.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    if (inAnyBundle(pkg)) continue
    rows.push(`dev\t${pkg.name}\t${pkg.version}\t${pkg.license || '（表記なし）'}`)
    if (!devAllowed(pkg))
      problems.push(`開発の道具に、許す一覧に無いライセンス: ${key(pkg)} — ${pkg.license || '表記なし'}`)
    else if (!isAllowed(pkg.license, BUNDLE_ALLOWED)) devNotes.push(`${key(pkg)} — ${pkg.license}`)
    if (isBanned(pkg.name) && !CONTENT_ONLY.includes(pkg.name))
      problems.push(`入れないと決めたものが入っている: ${key(pkg)}`)
  }
  writeFileSync(join(OUT, 'licenses.tsv'), `${rows.join('\n')}\n`)

  // NOTICE の 3章の一覧を、束から作る。
  const lists = Object.fromEntries(
    wheres.map((where) => {
      const found = bundles[where]
      return [
        where,
        listLines([...found.pkgs.values()].map((pkg) => ({ pkg, facts: factsOf(found.dirs.get(key(pkg)) ?? '') }))),
      ]
    }),
  ) as Record<Where, string[]>
  writeFileSync(
    join(OUT, 'notice-bundled.txt'),
    `${wheres.map((w) => [NOTICE_HEADINGS[w], ...lists[w], ''].join('\n')).join('\n')}`,
  )
  const noticePath = join(ROOT, 'NOTICE')
  const notice = readFileSync(noticePath, 'utf8')
  let expected = notice
  try {
    expected = replaceNoticeLists(notice, lists)
  } catch (error) {
    problems.push(String((error as Error).message))
  }
  if (expected !== notice) {
    if (write) {
      writeFileSync(noticePath, expected)
      console.log('NOTICE の 3章の一覧を、束から作り直した')
    } else {
      try {
        const missing = missingFromNotice(notice, {
          worker: bundles.worker.pkgs.values(),
          web: bundles.web.pkgs.values(),
          content: bundles.content.pkgs.values(),
          calc: bundles.calc.pkgs.values(),
        })
        for (const m of missing) problems.push(`束にあるのに、NOTICE の一覧に無い部品: ${m}`)
      } catch {
        /* 見出しの問題は、上の replaceNoticeLists で書いてある */
      }
      problems.push(
        'NOTICE の 3章の一覧が、束から作った一覧と違う。`bun run licenses --write` で作り直す（添える文は scripts/lib/notice-notes.ts）',
      )
    }
  }
  problems.push(...handCheckedProblems(wheres.flatMap((w) => [...bundles[w].pkgs.values()])))

  // 書体（画面の出力）。
  const dist = join(ROOT, 'packages', 'web', 'dist')
  problems.push(...fontProblems(distFiles(dist), write ? expected : notice, (path) => readIfExists(join(dist, path))))

  const count = (pkgs: Map<string, Pkg>) => {
    const by = new Map<string, number>()
    for (const p of pkgs.values()) by.set(p.license || '（表記なし）', (by.get(p.license || '（表記なし）') ?? 0) + 1)
    return [...by.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([l, n]) => `${l} ${n}`)
      .join('、')
  }
  const labels: Record<Where, string> = {
    worker: '本体の Worker',
    web: '画面',
    content: '中身の Worker',
    calc: '計算の Worker',
  }
  for (const where of wheres) {
    const found = bundles[where]
    console.log(`${labels[where]}の束: 自分のファイル ${found.own}、依存 ${found.pkgs.size} 個（${count(found.pkgs)}）`)
  }
  console.log(`  本体の Worker の大きさ ${(worker.bundleBytes / 1024).toFixed(1)} KiB`)
  console.log(`入っている全パッケージ: ${installed.size} 個（${count(installed)}）`)
  console.log(`空の部品に差し替えてあるもの: ${[...stubs].join('、') || 'なし'}`)
  if (!stubs.has('sharp')) problems.push('sharp が、空の部品（stubs/sharp）に差し替わっていない')
  if (!stubs.has('elkjs')) problems.push('elkjs が、空の部品（stubs/elkjs）に差し替わっていない')
  if (!stubs.has('@excalidraw/mermaid-to-excalidraw'))
    problems.push(
      '@excalidraw/mermaid-to-excalidraw が、空の部品（stubs/@excalidraw/mermaid-to-excalidraw）に差し替わっていない',
    )
  if (devNotes.length > 0) {
    console.log('開発の道具の、束には許さない種類（名指しの例外。束に入っていないので、止めない）:')
    for (const note of devNotes) console.log(`  ${note}`)
  }
  console.log(`一覧: ${relative(ROOT, join(OUT, 'licenses.tsv'))}`)
  if (problems.length > 0) {
    for (const p of problems) console.error(`NG: ${p}`)
    process.exit(1)
  }
  console.log('licenses: 問題なし')
  if (!existsSync(join(OUT, 'worker'))) process.exit(1)
}
