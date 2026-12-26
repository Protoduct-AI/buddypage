// 辞書の文の小さな読み手（SPEC_i18n_v01 8.2 の決まり2）。依存を足さない。
//
//   {name}                                   値を入れる
//   {count, plural, one {# file} other {# files}}   数で形が変わる（`#` に数が入る。入れ子は無し）
//
// 形の名前は CLDR のもの（zero・one・two・few・many・other）と `=数`。`other` は必ず書く。

export type PluralCase = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other' | `=${number}`
export type Part =
  | { type: 'text'; value: string }
  | { type: 'var'; name: string }
  | { type: 'plural'; name: string; cases: Partial<Record<PluralCase, Part[]>> }

const CASE = /^(zero|one|two|few|many|other|=\d+)$/

/** 閉じ括弧の位置（入れ子を数える）。無ければ -1。 */
function closing(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 文を部品に分ける。形が壊れていれば投げる（テストが全部の文で呼ぶ）。 */
export function parseMessage(text: string, inPlural = false): Part[] {
  const parts: Part[] = []
  let buffer = ''
  const flush = () => {
    if (buffer) parts.push({ type: 'text', value: buffer })
    buffer = ''
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i] as string
    if (ch !== '{') {
      buffer += ch
      i++
      continue
    }
    const end = closing(text, i)
    if (end < 0) throw new Error(`unclosed { in: ${text}`)
    const inner = text.slice(i + 1, end)
    const simple = inner.match(/^(\w+)$/)
    if (simple) {
      flush()
      parts.push({ type: 'var', name: simple[1] as string })
      i = end + 1
      continue
    }
    const plural = inner.match(/^(\w+),\s*plural,\s*([\s\S]*)$/)
    if (!plural) {
      // `{` で始まる、置き場所の印でない文（例: JSON の見本）は、そのまま出す。
      buffer += text.slice(i, end + 1)
      i = end + 1
      continue
    }
    if (inPlural) throw new Error(`nested plural in: ${text}`)
    flush()
    const name = plural[1] as string
    const body = plural[2] as string
    const cases: Partial<Record<PluralCase, Part[]>> = {}
    let j = 0
    while (j < body.length) {
      while (j < body.length && /\s/.test(body[j] as string)) j++
      if (j >= body.length) break
      const open = body.indexOf('{', j)
      if (open < 0) throw new Error(`plural case without text in: ${text}`)
      const selector = body.slice(j, open).trim()
      if (!CASE.test(selector)) throw new Error(`unknown plural case "${selector}" in: ${text}`)
      const close = closing(body, open)
      if (close < 0) throw new Error(`unclosed plural case in: ${text}`)
      cases[selector as PluralCase] = parseMessage(body.slice(open + 1, close), true)
      j = close + 1
    }
    if (!cases.other) throw new Error(`plural without "other" in: ${text}`)
    parts.push({ type: 'plural', name, cases })
    i = end + 1
  }
  flush()
  return parts
}

/** 文に出てくる置き場所の印の名前（数の形の名前も含む。並べて重なりを除いたもの）。 */
export function placeholders(text: string): string[] {
  const names = new Set<string>()
  const walk = (parts: Part[]) => {
    for (const part of parts) {
      if (part.type === 'var') names.add(part.name)
      else if (part.type === 'plural') {
        names.add(part.name)
        for (const sub of Object.values(part.cases)) if (sub) walk(sub)
      }
    }
  }
  walk(parseMessage(text))
  return [...names].sort()
}

/** 文を組む。知らない印はそのまま見せる（`{name}`）。 */
export function renderMessage(
  text: string,
  vars: Record<string, string | number>,
  category: (value: number) => Intl.LDMLPluralRule,
  /** `#` に入れる数の書き方（ICU と同じく、その言語の区切り。無ければ素の数）。 */
  formatCount: (value: number) => string = String,
): string {
  // 速さのため、印の無い文は分けずに返す。
  if (!text.includes('{')) return text
  const render = (parts: Part[], count?: number): string =>
    parts
      .map((part) => {
        if (part.type === 'text') return count === undefined ? part.value : part.value.replace(/#/g, formatCount(count))
        if (part.type === 'var') return part.name in vars ? String(vars[part.name]) : `{${part.name}}`
        const raw = vars[part.name]
        const value = typeof raw === 'number' ? raw : Number(raw)
        if (raw === undefined || Number.isNaN(value)) return `{${part.name}}`
        const exact = part.cases[`=${value}` as PluralCase]
        const chosen = exact ?? part.cases[category(value)] ?? (part.cases.other as Part[])
        return render(chosen, value)
      })
      .join('')
  let parts = parsed.get(text)
  if (!parts) {
    parts = parseMessage(text)
    parsed.set(text, parts)
  }
  return render(parts)
}

const parsed = new Map<string, Part[]>()
