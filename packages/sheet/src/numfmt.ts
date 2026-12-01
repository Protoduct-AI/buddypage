// 数の形（SPEC v07 S4・S19）。人が選べるのは7つ（標準、数、パーセント、通貨、日付、時刻、日時）。時刻と日時は、入力の
// 読み替え（`10:30`、`2026/11/26 10:30`）に要るので S19 で足した（選ぶ欄に出す。TS-5）。小数の桁（0〜6）も形に持つ。
// **関数の中の切り捨ては直せない**: `TEXT(A1,"h:mm")` は IronCalc の中で切り捨てるので、`10:31` が `10:30` になる
// （1,440 分のうち 646 分。`MINUTE()`・`HOUR()` はずれない。TS-1 で測った。S18 の確かめ②）。
//
// **日付・時刻・日時の表示は、IronCalc に任せず、ここで作る。** IronCalc 0.9.1 は時刻を表示する時に、秒の下を切り捨てる
// ので、ちょうどの分（`10:31` ＝ 631/1440）でも、浮動小数の誤差で1分前（`10:30`）に見える（1日 1,440 分のうち 704 分。
// TS-1 で測った。`=TEXT(46352.99999999,"h:mm:ss")` は `23:59:60` になる）。ここでは、いちばん近い秒に丸めてから出す。
// IronCalc の日付の番号は 1899-12-30 からの日数（1900-02-29 は無い。`DATE(1900,1,1)` は 2）。それに合わせる。
//
// 部屋（TS-2）は、形の文字を `parseNumFmtCode` で確かめ、ここにある形だけを通す。

export type NumFmtKind = 'general' | 'number' | 'percent' | 'currency' | 'date' | 'time' | 'datetime'

/** 人が選べる7つ（S4 の5つに、S19 で時刻と日時を足した）。 */
export const USER_NUM_FMT_KINDS: readonly NumFmtKind[] = [
  'general',
  'number',
  'percent',
  'currency',
  'date',
  'time',
  'datetime',
]

export interface NumFmt {
  kind: NumFmtKind
  /** 小数の桁（数・パーセント・通貨）。0〜6。 */
  decimals?: number
  /** 秒を出すか（時刻・日時）。 */
  seconds?: boolean
}

export const MAX_DECIMALS = 6

const zeros = (d: number) => (d > 0 ? `.${'0'.repeat(d)}` : '')

/** IronCalc に渡す形の文字。 */
export function numFmtCode(f: NumFmt): string {
  const d = Math.max(0, Math.min(MAX_DECIMALS, Math.trunc(f.decimals ?? 0)))
  switch (f.kind) {
    case 'general':
      return 'general'
    case 'number':
      return `#,##0${zeros(d)}`
    case 'percent':
      return `0${zeros(d)}%`
    case 'currency':
      return `"¥"#,##0${zeros(d)}`
    case 'date':
      return 'yyyy/mm/dd'
    case 'time':
      return f.seconds ? 'h:mm:ss' : 'h:mm'
    case 'datetime':
      return f.seconds ? 'yyyy/mm/dd h:mm:ss' : 'yyyy/mm/dd h:mm'
  }
}

const KNOWN = new Map<string, NumFmt>()
for (const kind of ['number', 'percent', 'currency'] as const)
  for (let d = 0; d <= MAX_DECIMALS; d++) KNOWN.set(numFmtCode({ kind, decimals: d }), { kind, decimals: d })
KNOWN.set('general', { kind: 'general' })
KNOWN.set('yyyy/mm/dd', { kind: 'date' })
for (const seconds of [false, true]) {
  KNOWN.set(numFmtCode({ kind: 'time', seconds }), { kind: 'time', seconds })
  KNOWN.set(numFmtCode({ kind: 'datetime', seconds }), { kind: 'datetime', seconds })
}

/** 形の文字を読む。ここに無い形は null（部屋は断る）。 */
export function parseNumFmtCode(code: unknown): NumFmt | null {
  if (typeof code !== 'string') return null
  const f = KNOWN.get(code)
  return f ? { ...f } : null
}

export const isDateTimeKind = (k: NumFmtKind) => k === 'date' || k === 'time' || k === 'datetime'

/** 日付の番号の範囲（IronCalc: 1900-01-01 が 2、9999-12-31 が 2958465）。 */
export const MIN_DATE_SERIAL = 2
export const MAX_DATE_SERIAL = 2_958_465

const EPOCH_MS = Date.UTC(1899, 11, 30)
const DAY_MS = 86_400_000

/** 年・月・日（グレゴリオ暦）→ 日付の番号。無い日（2月30日など）や範囲の外は null。 */
export function dateSerial(y: number, m: number, d: number): number | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null
  if (y < 1900 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null
  const ms = Date.UTC(y, m - 1, d)
  const back = new Date(ms)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null
  return Math.round((ms - EPOCH_MS) / DAY_MS)
}

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * 日付・時刻・日時の表示を作る。いちばん近い秒に丸める（日付だけの形は、いちばん近いミリ秒に丸めてから日を取る）。
 * 範囲の外（負、日付の番号の上限を越える）は null（呼ぶ側が IronCalc の表示を使う）。
 */
export function formatDateTime(value: number, f: NumFmt): string | null {
  if (!Number.isFinite(value) || value < 0) return null
  if (f.kind === 'date') {
    const days = Math.floor(Math.round(value * DAY_MS) / DAY_MS)
    if (days < MIN_DATE_SERIAL || days > MAX_DATE_SERIAL) return null
    const dt = new Date(EPOCH_MS + days * DAY_MS)
    return `${dt.getUTCFullYear()}/${pad(dt.getUTCMonth() + 1)}/${pad(dt.getUTCDate())}`
  }
  const total = Math.round(value * 86_400)
  const days = Math.floor(total / 86_400)
  const secs = total - days * 86_400
  const hh = Math.floor(secs / 3600)
  const mm = Math.floor((secs % 3600) / 60)
  const ss = secs % 60
  const time = `${hh}:${pad(mm)}${f.seconds ? `:${pad(ss)}` : ''}`
  if (f.kind === 'time') return time
  if (f.kind !== 'datetime') return null
  if (days < MIN_DATE_SERIAL || days > MAX_DATE_SERIAL) return null
  const dt = new Date(EPOCH_MS + days * DAY_MS)
  return `${dt.getUTCFullYear()}/${pad(dt.getUTCMonth() + 1)}/${pad(dt.getUTCDate())} ${time}`
}
