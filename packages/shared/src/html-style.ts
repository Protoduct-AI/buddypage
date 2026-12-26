// HTML のスライドの開きタグの `style` の値を読む小さな文法と、微調整が書いてよい宣言（SPEC_slides_ext_v03 5.2・8.2 の 4。TJ-1）。
//
// 読むのは `名前: 値;` の並びだけ。CSS として解釈しない。**少しでも怪しければ読まない（null）**: 書き戻しは、読めた時だけ行い、
// 読めない `style` を持つ要素は「画面では直せません。ソースの欄か AI で」に回す（9.4）。
//
// 断るもの: `{`・`}`・`\`・`&`（属性の値では参照が解かれ、見た目と読みがずれる）・`/*`（注釈）・`<`、閉じない引用符・かっこ、
// かっこ・引用符の中の `;`（区切りの読み違いを避けるため、まとめて断る）、`:` の無い宣言、名前の形が違う宣言、空の値。
// 空の宣言（`;;`）は飛ばす（CSS も飛ばす。2人が同時に `;` を足すとできる）。

/** 宣言1つ。位置は `style` の値の中の位置（UTF-16）。`[start, end)` は名前の頭から `;` の次まで（最後の宣言で `;` が無ければ値の終わりまで）。 */
export interface StyleDecl {
  /** 名前（小文字。`--` で始まる名前は、書いたまま）。 */
  name: string
  /** 値（前後の空白を除いたもの）。 */
  value: string
  start: number
  end: number
  /** `;` で閉じているか。 */
  closed: boolean
}

const NAME = /^(--[A-Za-z0-9_-]+|-?[A-Za-z][A-Za-z0-9-]*)$/
const BAD = /[{}\\&<]|\/\*/

/** `style` の値を宣言の並びにする。読めなければ null。空・空白だけは空の並び。 */
export function parseStyleDecls(value: string): StyleDecl[] | null {
  if (BAD.test(value)) return null
  const out: StyleDecl[] = []
  let i = 0
  const n = value.length
  while (i < n) {
    while (i < n && /\s/.test(value[i] as string)) i++
    if (i >= n) break
    if (value[i] === ';') {
      i++ // 空の宣言（`;;`。同時に `;` を足した時にできる）は飛ばす
      continue
    }
    const start = i
    let depth = 0
    let quote: string | null = null
    let colon = -1
    let j = i
    for (; j < n; j++) {
      const c = value[j] as string
      if (quote) {
        if (c === quote) quote = null
        else if (c === ';') return null
        continue
      }
      if (c === '"' || c === "'") quote = c
      else if (c === '(') depth++
      else if (c === ')') {
        if (depth === 0) return null
        depth--
      } else if (c === ';') {
        if (depth > 0) return null
        break
      } else if (c === ':' && colon < 0 && depth === 0) colon = j
    }
    if (quote || depth > 0 || colon < 0) return null
    const rawName = value.slice(start, colon).trim()
    if (!NAME.test(rawName)) return null
    const v = value.slice(colon + 1, j).trim()
    if (v === '') return null
    const closed = j < n
    out.push({
      name: rawName.startsWith('--') ? rawName : rawName.toLowerCase(),
      value: v,
      start,
      end: closed ? j + 1 : j,
      closed,
    })
    i = closed ? j + 1 : j
  }
  return out
}

/** 宣言1つの文字（入れる形。`名前: 値;`）。 */
export const declText = (name: string, value: string) => `${name}: ${value};`

/** 微調整が書く数の範囲（5.2。仮の値）。 */
export const ADJUST_LIMITS = {
  translate: 4000,
  posMin: -1280,
  posMax: 2560,
  sizeMin: 4,
  sizeMax: 2560,
  fontMin: 8,
  fontMax: 400,
  zMin: -999,
  zMax: 999,
} as const

/** 小数1けたの数（`-0` は書かない）。 */
const NUM = /^-?(0|[1-9]\d{0,4})(\.\d)?$/
const PX = (min: number, max: number) => (v: string) => {
  const m = /^(-?[\d.]+)px$/.exec(v)
  if (!m || !NUM.test(m[1] as string) || m[1] === '-0' || m[1]?.startsWith('-0.0')) return false
  const x = Number(m[1])
  return x >= min && x <= max
}
const COLOR = (v: string) => /^#[0-9a-f]{6}$/.test(v) || /^var\(--bp-[a-z0-9]+(?:-[a-z0-9]+)*\)$/.test(v)
const L = ADJUST_LIMITS

/**
 * 微調整が書いてよい宣言と、値の形（5.2 の表。これ以外は書かない＝J4）。値は本体が数と決まった言葉から作る。ここは最後の門。
 * `url(`・引用符・`;` を含む値は、どれにも当たらない。
 */
const ALLOWED: Readonly<Record<string, (v: string) => boolean>> = {
  translate: (v) => {
    const p = v.split(' ')
    const ok = PX(-L.translate, L.translate)
    return p.length === 2 && ok(p[0] as string) && ok(p[1] as string)
  },
  left: PX(L.posMin, L.posMax),
  top: PX(L.posMin, L.posMax),
  width: PX(L.sizeMin, L.sizeMax),
  height: PX(L.sizeMin, L.sizeMax),
  'box-sizing': (v) => v === 'border-box',
  flex: (v) => v === 'none',
  position: (v) => v === 'relative' || v === 'absolute',
  color: COLOR,
  'background-color': COLOR,
  'border-color': COLOR,
  'font-size': PX(L.fontMin, L.fontMax),
  'z-index': (v) => /^-?(0|[1-9]\d{0,2})$/.test(v) && v !== '-0' && Math.abs(Number(v)) <= L.zMax,
}

/** 書いてよい宣言か（名前と値の両方）。 */
export function isAdjustDecl(name: string, value: string): boolean {
  const ok = Object.hasOwn(ALLOWED, name) ? ALLOWED[name] : undefined
  return ok?.(value) === true
}

/** 数を1けたに丸めて `px` を付ける（`-0` は `0`）。 */
export function adjustPx(n: number): string {
  const r = Math.round(n * 10) / 10
  return `${Object.is(r, -0) ? 0 : r}px`
}
