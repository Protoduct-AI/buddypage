// 見た目の値の直書きを見つける検査（SPEC 4.2 の決まり1）。`bun run lint:tokens`。
//
// 部品は、色・丸み・影・書体・文字の大きさを、デザイントークン（packages/web/src/tokens/tokens.css の
// CSS 変数）から引く。値を直に書くと、見た目の切り替え（A・B・C）が効かなくなる。
//
// 色は、値の書き方を全部止める: #fff、rgb(…)、Tailwind の色の番号（bg-red-500）、CSS の色の名前（red、white）。
// transparent・currentColor・inherit などは通す。
//
// 見る所: packages/web の src（*.ts、*.tsx、*.css）と index.html。
// 見ない所: tokens/tokens.css と tokens.json（値を書く、ただ1つの場所）、テスト。
//
// どうしても要る直書きは、その行か前の行に `lint-tokens-ignore: 理由` と書く（理由は必須）。
//
// 余白: Tailwind の決まった刻み（p-4 = 16px）は見ない。トークンの --space-* と同じ 4px 刻みのため。
// 止めるのは、角かっこの任意の値（p-[13px]、gap-[0.3rem]、top-[7px] など）。刻みから外れた値を
// 部品に直に書かせないため。トークンを引く形（p-(--space-4)、p-[var(--space-4)]）は通す。

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, stripComments, walk } from './lib/files'
import { NAMED_COLORS, namedColors } from './lib/named-colors'

export type Rule = 'color' | 'radius' | 'font-family' | 'font-size' | 'shadow' | 'spacing'

export interface Violation {
  file: string
  line: number
  column: number
  rule: Rule
  found: string
  hint: string
}

const HINT: Record<Rule, string> = {
  color:
    '色は、部品の名前（bg-background、text-muted-foreground）か、トークン（bg-(--color-bg-sunken)、var(--color-…)）で書く。値（#fff、rgb(…)、red、white）は書かない',
  radius: '丸みは、役割のトークンで書く（rounded-(--radius-card)、var(--radius-…)）',
  'font-family': '書体は、font-sans・font-display・font-mono か var(--font-…) で書く',
  'font-size': '文字の大きさは、役割で書く（text-ui、text-small、text-caption、var(--text-…-size)）',
  shadow: '影は、トークンで書く（shadow-(--shadow-float)、var(--shadow-…)）',
  spacing:
    '余白と位置は、決まった刻み（p-4、gap-2、top-1/2）か、トークン（p-(--space-4)）で書く。角かっこの値は書かない',
}

const PALETTE =
  'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const COLOR_UTILS =
  'bg|text|border|ring|ring-offset|outline|fill|stroke|from|via|to|decoration|divide|shadow|accent|caret|placeholder|inset-ring|inset-shadow'
// 余白と位置のクラス: padding、margin、gap、space、inset（top・right・bottom・left・start・end を含む）、scroll の余白。
const SPACING_UTILS =
  'p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xytrblse])?|top|right|bottom|left|start|end|scroll-[mp][xytrblse]?'
const B = '(?<![\\w-])' // クラスの始まり（`hover:` などの接頭辞の後ろも含む）
const E = '(?![\\w-])'

interface Pattern {
  rule: Rule
  re: RegExp
  /** クラスの名前の決まり（引用符の中だけを見る）か、CSS・style の値の決まりか。 */
  where: 'class' | 'value'
}

const PATTERNS: Pattern[] = [
  // --- 色 ---
  { rule: 'color', where: 'value', re: /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g },
  { rule: 'color', where: 'value', re: /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((?!\s*(?:from\s+)?var\()/g },
  {
    rule: 'color',
    where: 'class',
    re: new RegExp(`${B}(?:${COLOR_UTILS})-(?:${PALETTE})-\\d{2,3}(?:/\\d+)?${E}`, 'g'),
  },
  { rule: 'color', where: 'class', re: new RegExp(`${B}(?:${COLOR_UTILS})-(?:white|black)(?:/\\d+)?${E}`, 'g') },
  {
    rule: 'color',
    where: 'class',
    re: new RegExp(`${B}(?:${COLOR_UTILS})-\\[(?:#|rgb|hsl|oklch|oklab)[^\\]]*\\]`, 'g'),
  },
  // 色の名前を、角かっこの値に書いたもの（bg-[red]）。
  { rule: 'color', where: 'class', re: new RegExp(`${B}(?:${COLOR_UTILS})-\\[(?:${NAMED_COLORS})\\]`, 'gi') },
  // --- 丸み ---
  { rule: 'radius', where: 'class', re: new RegExp(`${B}rounded(?:-(?:[trblse]{1,2}|[xy]))?${E}(?!\\()`, 'g') },
  { rule: 'radius', where: 'class', re: new RegExp(`${B}rounded(?:-(?:[trblse]{1,2}|[xy]))?-(?:xl|[2-9]xl)${E}`, 'g') },
  {
    rule: 'radius',
    where: 'class',
    re: new RegExp(`${B}rounded(?:-(?:[trblse]{1,2}|[xy]))?-\\[(?!var\\(--)[^\\]]*\\]`, 'g'),
  },
  {
    rule: 'radius',
    where: 'value',
    re: /\bborder(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius\s*:\s*(?!\s*(?:var\(|0\b|inherit|initial|unset))[^;}\n]+/g,
  },
  {
    rule: 'radius',
    where: 'value',
    re: /\bborder(?:Top|Bottom)?(?:Left|Right)?Radius\s*:\s*(?!\s*['"`]?var\()[^,}\n]+/g,
  },
  // --- 書体 ---
  { rule: 'font-family', where: 'value', re: /\bfont-family\s*:\s*(?!\s*(?:var\(|inherit|initial|unset))[^;}\n]+/g },
  { rule: 'font-family', where: 'value', re: /\bfontFamily\s*:\s*(?!\s*['"`]?var\()[^,}\n]+/g },
  { rule: 'font-family', where: 'class', re: new RegExp(`${B}font-\\[(?!var\\(--)[^\\]]*\\]`, 'g') },
  // --- 文字の大きさ ---
  { rule: 'font-size', where: 'class', re: new RegExp(`${B}text-(?:xs|sm|base|lg|xl|[2-9]xl)${E}`, 'g') },
  { rule: 'font-size', where: 'class', re: new RegExp(`${B}text-\\[\\d[^\\]]*\\]`, 'g') },
  { rule: 'font-size', where: 'value', re: /\bfont-size\s*:\s*(?!\s*(?:var\(|inherit|initial|unset))[^;}\n]+/g },
  { rule: 'font-size', where: 'value', re: /\bfontSize\s*:\s*(?!\s*['"`]?var\()[^,}\n]+/g },
  // --- 影 ---
  {
    rule: 'shadow',
    where: 'class',
    re: new RegExp(`${B}(?:drop-)?shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner))?${E}(?!\\()`, 'g'),
  },
  { rule: 'shadow', where: 'class', re: new RegExp(`${B}(?:drop-)?shadow-\\[(?!var\\(--)[^\\]]*\\]`, 'g') },
  { rule: 'shadow', where: 'value', re: /\bbox-shadow\s*:\s*(?!\s*(?:var\(|none|inherit|initial|unset))[^;}\n]+/g },
  { rule: 'shadow', where: 'value', re: /\bboxShadow\s*:\s*(?!\s*['"`]?(?:var\(|none))[^,}\n]+/g },
  // --- 余白（角かっこの任意の値だけ。負の値の `-m-[…]` も） ---
  { rule: 'spacing', where: 'class', re: new RegExp(`${B}-?(?:${SPACING_UTILS})-\\[(?!var\\(--)[^\\]]*\\]`, 'g') },
]

// 理由は必須。コメントの閉じる印（`*/`、`-->`）だけでは、理由にならない（文字か数字が1つは要る）。
const IGNORE = /lint-tokens-ignore:[ \t]*[\p{L}\p{N}]/u

/** その桁が、引用符（' " `）の中かどうか。クラスの名前の決まりは、文字列の中だけを見る。 */
function insideQuotes(line: string, index: number): boolean {
  let quote: string | null = null
  for (let i = 0; i < index; i++) {
    const ch = line[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'" || ch === '`') quote = ch
  }
  return quote !== null
}

export function lintSource(file: string, text: string): Violation[] {
  const isCss = file.endsWith('.css')
  const raw = text.split('\n')
  const code = stripComments(text).split('\n')
  const out: Violation[] = []
  for (let i = 0; i < code.length; i++) {
    const line = code[i]
    if (IGNORE.test(raw[i]) || (i > 0 && IGNORE.test(raw[i - 1]))) continue
    for (const pattern of PATTERNS) {
      // CSS では、クラスの名前は @apply の行にだけ出る。
      if (pattern.where === 'class' && isCss && !line.includes('@apply')) continue
      pattern.re.lastIndex = 0
      for (let m = pattern.re.exec(line); m; m = pattern.re.exec(line)) {
        if (pattern.where === 'class' && !isCss && !insideQuotes(line, m.index)) continue
        out.push({
          file,
          line: i + 1,
          column: m.index + 1,
          rule: pattern.rule,
          found: m[0].trim(),
          hint: HINT[pattern.rule],
        })
      }
    }
    // 色の名前（red、white など）。色を受ける項目の、値の中だけを見る（lib/named-colors.ts）。
    for (const hit of namedColors(line, isCss)) {
      out.push({ file, line: i + 1, column: hit.index + 1, rule: 'color', found: hit.text, hint: HINT.color })
    }
  }
  return out
}

/** 検査するファイル（リポジトリの根からの道）。 */
export function targetFiles(): string[] {
  const src = walk(
    'packages/web/src',
    (p) =>
      /\.(ts|tsx|css)$/.test(p) &&
      !/\.test\.tsx?$/.test(p) &&
      !p.startsWith('packages/web/src/test/') &&
      p !== 'packages/web/src/tokens/tokens.css',
  )
  return [...src, ...walk('packages/web/index.html')]
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const files = args.length > 0 ? args : targetFiles()
  const violations = files.flatMap((file) => lintSource(file, readFileSync(join(ROOT, file), 'utf8')))
  for (const v of violations) console.error(`${v.file}:${v.line}:${v.column}: [${v.rule}] ${v.found}\n    ${v.hint}`)
  if (violations.length > 0) {
    console.error(`\nlint:tokens: ${violations.length} 件の直書き（${files.length} ファイルを見た）`)
    process.exit(1)
  }
  console.log(`lint:tokens: 直書きなし（${files.length} ファイルを見た）`)
}
