// 入力の読み替え（SPEC v07 S4）と、値を IronCalc に渡す形（S10）。
//
// **値は、型つきで持つ**（数・文字・真偽）。IronCalc に生の入力を渡して読ませない。理由（TS-1 で IronCalc 0.9.1 を確かめた）:
// IronCalc は `+A1`・`-A1` を式 `=A1`・`=-A1` にする（`=` で始まる文字だけでなく）。だから値のセルの文字をそのまま渡すと、
// ID で持っていない式が生まれ、断る関数の検査（S6）もすり抜ける（`-RAND()` は乱数の式になる）。
// → 文字は**いつも**前に `'` を付けて渡す（S10 を広げた）。数と真偽は、ここで読んだ型のまま渡す。
// 読み替えは、部屋・画面・道具で同じになるように、IronCalc を使わずにここで決める。
//
// 読む形（前後の空白は外して見る。全角の数字・記号は NFKC で半角にして見る。読めなければ、打った文字のまま文字にする）:
//   数       123、-1.5、.5、1e3、1,000、1,000.25            （`,` があれば「数」の形、小数の桁は打った桁）
//   パーセント 50%、12.5%                                  （値は 1/100）
//   通貨     ¥1,000、￥1000、-¥1,000、¥-1,000              （「通貨」の形）
//   日付     2026/11/26、2026-11-26                       （「日付」の形。1900〜9999 年。無い日は文字）
//   時刻     10:30、9:05:30                               （「時刻」の形。0:00〜23:59:59）
//   日時     2026/11/26 10:30                             （「日時」の形）
//   真偽     TRUE、false
//   式       = で始まる（前に空白があれば文字）
//   文字     ' で始めると、残りを文字として入れる（Excel と同じ。'=1+1 は文字の =1+1）
// 読まない（文字のまま）: `$1,000`・`€1,000`（IronCalc は数にするが、当方の通貨の形は円だけ）、`11/26/2026`（月と日の順が
// 決まらない）、`(100)`、`令和8年11月26日`、`1,000円`。

import { dateSerial, MAX_DECIMALS, type NumFmt } from './numfmt'

export type CellValue = string | number | boolean

export type Interpreted =
  | { kind: 'empty' }
  | { kind: 'formula'; text: string }
  | { kind: 'value'; value: CellValue; format?: NumFmt }

const NUM = /^([+-]?)(\d+(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/
const GROUPED = /^([+-]?)(\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/
const CURRENCY = /^([+-]?)¥([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/
const DATE = /^(\d{4})([/-])(\d{1,2})\2(\d{1,2})$/
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/
const DATETIME = /^(\d{4})([/-])(\d{1,2})\2(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/

const decimalsOf = (frac: string | undefined) => Math.min(MAX_DECIMALS, frac?.length ?? 0)

function num(s: string): number | null {
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  // 小さすぎて 0 に落ちる数（`1e-400`）は、数にしない（黙って 0 にしない。文字のまま）。
  if (n === 0 && /[1-9]/.test(s.replace(/[eE][+-]?\d+$/, ''))) return null
  return n === 0 ? 0 : n // -0 は 0
}

function timeFraction(h: string, m: string, s: string | undefined): number | null {
  const hh = Number(h)
  const mm = Number(m)
  const ss = s === undefined ? 0 : Number(s)
  if (hh > 23 || mm > 59 || ss > 59) return null
  return (hh * 3600 + mm * 60 + ss) / 86_400
}

/** 数・パーセント・通貨・日付・時刻・日時・真偽として読む。読めなければ null。 */
export function parseValueText(text: string): { value: number | boolean; format?: NumFmt } | null {
  const t = text
    .normalize('NFKC')
    .replace(/[−‒–﹣]/g, '-') // マイナスの字
    .trim()
  if (t === '') return null
  if (/^(true|false)$/i.test(t)) return { value: t.toUpperCase() === 'TRUE' }
  let m = NUM.exec(t)
  if (m) {
    const n = num(t)
    return n === null ? null : { value: n }
  }
  m = GROUPED.exec(t)
  if (m) {
    const n = num(`${m[1]}${m[2].replaceAll(',', '')}${m[3] ? `.${m[3]}` : ''}`)
    return n === null ? null : { value: n, format: { kind: 'number', decimals: decimalsOf(m[3]) } }
  }
  if (t.endsWith('%')) {
    const body = t.slice(0, -1).trimEnd()
    const g = GROUPED.exec(body)
    const plain = NUM.exec(body)
    const digits = g ? `${g[1]}${g[2].replaceAll(',', '')}${g[3] ? `.${g[3]}` : ''}` : plain ? body : null
    if (digits !== null) {
      const n = num(digits)
      if (n === null) return null
      const frac = g ? g[3] : (plain?.[3] ?? plain?.[4])
      // 12.5% は 0.125。表示の小数の桁は、打った桁。
      return { value: num(String(n / 100)) ?? 0, format: { kind: 'percent', decimals: decimalsOf(frac) } }
    }
    return null
  }
  m = CURRENCY.exec(t)
  if (m) {
    if (m[1] && m[2]) return null // 符号は1つだけ
    const sign = m[1] || m[2]
    const n = num(`${sign}${m[3].replaceAll(',', '')}${m[4] ? `.${m[4]}` : ''}`)
    return n === null ? null : { value: n, format: { kind: 'currency', decimals: decimalsOf(m[4]) } }
  }
  m = DATE.exec(t)
  if (m) {
    const s = dateSerial(Number(m[1]), Number(m[3]), Number(m[4]))
    return s === null ? null : { value: s, format: { kind: 'date' } }
  }
  m = TIME.exec(t)
  if (m) {
    const f = timeFraction(m[1], m[2], m[3])
    return f === null ? null : { value: f, format: { kind: 'time', seconds: m[3] !== undefined } }
  }
  m = DATETIME.exec(t)
  if (m) {
    const s = dateSerial(Number(m[1]), Number(m[3]), Number(m[4]))
    const f = timeFraction(m[5], m[6], m[7])
    if (s === null || f === null) return null
    return { value: s + f, format: { kind: 'datetime', seconds: m[7] !== undefined } }
  }
  return null
}

/** 人が打った文字（格子の入力、貼り付けの1セル）を読む。 */
export function interpretInput(raw: string): Interpreted {
  if (raw === '') return { kind: 'empty' }
  if (raw.startsWith("'")) return { kind: 'value', value: raw.slice(1) }
  if (raw.startsWith('=') && raw.length > 1) return { kind: 'formula', text: raw }
  const parsed = parseValueText(raw)
  if (parsed) return { kind: 'value', value: parsed.value, format: parsed.format }
  return { kind: 'value', value: raw }
}

/** 値として持てるか（部屋の検査。数は有限、文字は上限の字数まで）。 */
export function isCellValue(v: unknown, maxChars: number): v is CellValue {
  if (typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  return typeof v === 'string' && v.length <= maxChars
}

/**
 * 値を IronCalc の `setUserInput` に渡す形（S10）。文字は、いつも前に `'` を付ける（`=`・`+`・`-`・`@` で始まっても、
 * 式にならない。`'` で始まる文字も、そのまま出る）。数は、JavaScript の最短の表し方（IronCalc は `1e+21` も読む）。
 * 空の文字は空（呼ぶ側は、セルを空にする）。
 */
export function engineInputForValue(v: CellValue): string {
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('engineInputForValue: the number must be finite')
    return String(v === 0 ? 0 : v)
  }
  return v === '' ? '' : `'${v}`
}
