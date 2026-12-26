// 画面のコードに、辞書の外の文を書かない（SPEC_i18n_v01 8.2 の決まり3）。`bun run lint` から呼ぶ。
//
// packages/web/src の .ts・.tsx（テスト、`i18n/`、`test/` を除く）で、次があれば落ちる:
//   ja    コメントの外の日本語の文字（文字列、JSX の文、正規表現）
//   cmp   言語の直の比べ（`=== 'ja'`、`'zh-Hans' !==`、`case 'ko':`、`.startsWith('ja')`、`localeCompare(a, b, 'ja')`）
//   intl  `toLocale…String(` と `Intl.…(`（new の有無を問わない。日付・数は i18n/format.ts からだけ呼ぶ。A6）
//
// 許す所は下の ALLOWED に、理由と一緒に書く。TODO_TI2 は、TI-2（辞書の外の文を入れる作業）が消していく今の残り。
// 数が増えても減っても落ちる（減ったら、この表を直す。表が今の姿から離れないように）。

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const SRC = join(ROOT, 'packages', 'web', 'src')

export type Rule = 'ja' | 'cmp' | 'intl'
type Counts = Partial<Record<Rule, number>>

/** いつまでも許す所（道は packages/web/src から）。 */
export const ALLOWED: Readonly<Record<string, { rules: readonly Rule[]; why: string }>> = {
  'lib/startup.ts': {
    rules: ['ja'],
    why: '辞書を読めないときの決まった文（日英を並べたもの。8.2 の決まり1）',
  },
  'i18n/format.ts': { rules: ['intl'], why: 'Intl を呼ぶ唯一の所' },
  'doc/room-relay.ts': { rules: ['ja'], why: 'ブラウザーのテストだけが読む、部屋の代わり（本体から読まない。文書の中身の既定のタブ名）' },
  'board/fonts.ts': { rules: ['ja'], why: '書体を先に読むための見本の字（Aあ亜1。画面に出さない）' },
}

/** TI-2 が消す、今の残り（main d1926df の時点の数）。TI-2 で 0 になった。新しく足さない。 */
export const TODO_TI2: Readonly<Record<string, Counts>> = {}

const JAPANESE = /[぀-ヿ㐀-䶿一-鿿＀-￯]/
// 言語の印（一覧の 10 と、その地域つきの形）
const CODE = '(?:ja|en|zh(?:-Han[st])?|ko|es|fr|de|pt(?:-BR)?|id)(?:-[A-Za-z]{2,4})?'
const Q = '[\'"`]'
const LOCALE_COMPARE = new RegExp(
  [
    String.raw`[!=]==?\s*` + Q + CODE + Q,
    Q + CODE + Q + String.raw`\s*[!=]==?`,
    String.raw`\bcase\s+` + Q + CODE + Q + String.raw`\s*:`,
    String.raw`\.startsWith\(\s*` + Q + CODE + Q,
    String.raw`\blocaleCompare\([^)]*,\s*` + Q + CODE + Q,
  ].join('|'),
  'g',
)
// `new` の無い `Intl.DateTimeFormat(…)` も拾う（型の `Intl.LDMLPluralRule` などの、呼ばない名前は拾わない）。
const INTL = /\btoLocale\w*String\(|\bIntl\.[A-Z]\w*\s*\(/g

/**
 * コメントを空白に替える（行の数は変えない）。文字列・テンプレート・正規表現の中の `//` は残す。
 * 細かい文法は追わない、見張り用の粗い読み手。
 */
export function stripComments(source: string): string {
  let out = ''
  let i = 0
  let prevSignificant = ''
  const templateDepth: number[] = []
  let braceDepth = 0
  while (i < source.length) {
    const ch = source[i] as string
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }
    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' '
        i++
      }
      out += '  '
      i += 2
      continue
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1
      while (j < source.length && source[j] !== ch && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1
      out += source.slice(i, j + 1)
      i = j + 1
      prevSignificant = ch
      continue
    }
    if (
      ch === '`' ||
      (ch === '}' && templateDepth.length > 0 && templateDepth[templateDepth.length - 1] === braceDepth)
    ) {
      if (ch === '}') templateDepth.pop()
      let j = i + 1
      while (j < source.length && source[j] !== '`') {
        if (source[j] === '\\') {
          j += 2
          continue
        }
        if (source[j] === '$' && source[j + 1] === '{') break
        j++
      }
      if (source[j] === '$') {
        templateDepth.push(braceDepth)
        out += source.slice(i, j + 2)
        i = j + 2
      } else {
        out += source.slice(i, j + 1)
        i = j + 1
      }
      prevSignificant = '`'
      continue
    }
    if (ch === '/' && (prevSignificant === '' || /[(,=:[!&|?{};+\-*%~^]/.test(prevSignificant))) {
      // 正規表現
      let j = i + 1
      let inClass = false
      while (j < source.length && source[j] !== '\n') {
        const c = source[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) break
        j++
      }
      out += source.slice(i, j + 1)
      i = j + 1
      prevSignificant = '/'
      continue
    }
    if (ch === '{') braceDepth++
    if (ch === '}') braceDepth--
    if (!/\s/.test(ch)) prevSignificant = ch
    // `return /x/` のような、語の後の正規表現
    if (/\w/.test(ch)) {
      let j = i
      while (j < source.length && /\w/.test(source[j] as string)) j++
      const word = source.slice(i, j)
      out += word
      i = j
      prevSignificant = word === 'return' || word === 'typeof' || word === 'case' ? '=' : 'a'
      continue
    }
    out += ch
    i++
  }
  return out
}

export function countRules(source: string): Counts {
  const code = stripComments(source)
  const counts: Counts = {}
  const lines = code.split('\n')
  const ja = lines.filter((line) => JAPANESE.test(line)).length
  const cmp = code.match(LOCALE_COMPARE)?.length ?? 0
  const intl = code.match(INTL)?.length ?? 0
  if (ja) counts.ja = ja
  if (cmp) counts.cmp = cmp
  if (intl) counts.intl = intl
  return counts
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* walk(path)
    else yield path
  }
}

export function isChecked(rel: string): boolean {
  if (!/\.(ts|tsx)$/.test(rel) || /\.d\.ts$/.test(rel)) return false
  // テストと、テストだけが読む部品（`testing.tsx`、ブラウザーのテストの `*-fixture.tsx`）
  if (/\.test\.(ts|tsx)$/.test(rel) || /(^|\/)(test-[^/]*|testing\.tsx?|[^/]*-fixture\.tsx?)$/.test(rel)) return false
  return !rel.startsWith('i18n/') && !rel.startsWith('test/')
}

export function check(files: Iterable<[string, string]>): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const [rel, source] of files) {
    if (!isChecked(rel)) continue
    seen.add(rel)
    const counts = countRules(source)
    const allowed = ALLOWED[rel]?.rules ?? []
    const known = TODO_TI2[rel] ?? {}
    for (const rule of ['ja', 'cmp', 'intl'] as const) {
      if (allowed.includes(rule)) continue
      const n = counts[rule] ?? 0
      const k = known[rule] ?? 0
      if (n > k)
        problems.push(
          `${rel}: ${n} ${rule} (allowed ${k}). Put UI text in packages/web/src/i18n, compare locales through the i18n helpers, and format dates and numbers with i18n/format.ts.`,
        )
      else if (n < k)
        problems.push(
          `${rel}: ${rule} went down to ${n} (list says ${k}). Update TODO_TI2 in scripts/check-i18n-source.ts.`,
        )
    }
  }
  for (const rel of Object.keys(TODO_TI2)) if (!seen.has(rel)) problems.push(`${rel}: in TODO_TI2 but not found`)
  return problems
}

if (import.meta.main) {
  const files: [string, string][] = []
  for (const path of walk(SRC)) files.push([relative(SRC, path), readFileSync(path, 'utf8')])
  if (process.argv.includes('--baseline')) {
    const out: Record<string, Counts> = {}
    for (const [rel, source] of files) {
      if (!isChecked(rel)) continue
      const counts = countRules(source)
      const allowed = ALLOWED[rel]?.rules ?? []
      for (const rule of allowed) delete counts[rule]
      if (Object.keys(counts).length > 0) out[rel] = counts
    }
    console.log(JSON.stringify(out, null, 2))
    process.exit(0)
  }
  const problems = check(files)
  for (const p of problems) console.error(`check-i18n-source: ${p}`)
  process.exit(problems.length > 0 ? 1 : 0)
}
