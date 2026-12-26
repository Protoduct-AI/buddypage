// グラフの塊（T2b-12。SPEC v08 の D13）。Markdown の囲み ```chart の文を読み、棒・折れ線・円を、自前の SVG で描く。
//
// 書き方（`get_guide` と同じ）:
//
//   ```chart
//   type: bar            ← bar（棒）・line（折れ線）・pie（円）。日本語の「棒」「折れ線」「円」も読む。無ければ bar
//   title: 月ごとの売上   ← 任意
//   | 月 | 東京 | 大阪 |  ← 表（Markdown の表、またはカンマ・タブ区切り）。1行目は見出し。1列目は項目の名前
//   |---|---|---|
//   | 1月 | 120 | 80 |
//   ```
//
// - **数でないセルは飛ばす**（空、文字。数えて知らせる）。数の形: `1,234`・`12.5`・`-3`・`45%`・`¥1,200`・全角の数字。
// - 円は、最初の系列だけを使う。0 以下は描けないので飛ばす。
// - 描ける数が1つも無ければ、描けない（理由の言葉を返す。画面は文を見せて直させる）。
//
// **守り**: 文は利用者・エージェントが書いた信用しない文字。SVG には、文字を必ず XML の逃がしを通して入れる
// （`esc`）。色・形・数は、ここで決めた値だけ（文から色や属性は取らない）。出来た SVG は、画面では `data:` の画像として
// だけ使う（スクリプトも外の読み込みも動かない）。DOM も通信も使わない（部屋・テストでも動く）。
//
// 色だけに頼らない区別（WCAG 1.4.1）: 系列ごとに、色に加えて、棒は模様、折れ線は線の形と点の形を変える。凡例にも
// 同じ模様と点を出す。円は、各切れの横に名前と割合の文字を出す。代わりの文字（`alt`）と、表（`table`）も返す。

export const CHART_TYPES = ['bar', 'line', 'pie'] as const
export type ChartType = (typeof CHART_TYPES)[number]

/** 上限（仮の値）。越えた分は描かない（数えて知らせる）。 */
export const CHART_LIMITS = {
  /** 項目（行）の数。 */
  rows: 100,
  /** 系列（数の列）の数。 */
  series: 8,
  /** 1つの名前の字数。越えたら切る。 */
  labelChars: 80,
  /** 題の字数。 */
  titleChars: 120,
  /** 文の字数。越えたら描かない。 */
  sourceChars: 100_000,
} as const

export interface ChartData {
  type: ChartType
  title: string
  /** 1列目の見出し（無ければ空）。 */
  categoryLabel: string
  /** 項目の名前（行の順）。 */
  categories: string[]
  series: { name: string; values: (number | null)[] }[]
  /** 飛ばしたセル（数でない、円で 0 以下）の数。 */
  skipped: number
  /** 上限を越えて描かなかった行・列の数。 */
  dropped: number
}

export type ChartParse = { ok: true; chart: ChartData } | { ok: false; reason: ChartFailure }

/** 描けない理由（画面が言葉にする）。 */
export type ChartFailure = 'empty' | 'no_numbers' | 'too_large' | 'unknown_type'

const TYPE_NAMES: Record<string, ChartType> = {
  bar: 'bar',
  column: 'bar',
  棒: 'bar',
  棒グラフ: 'bar',
  line: 'line',
  折れ線: 'line',
  折れ線グラフ: 'line',
  pie: 'pie',
  円: 'pie',
  円グラフ: 'pie',
}

const clip = (s: string, max: number) => {
  const chars = Array.from(s)
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s
}

/** 見えない制御文字を除いて、前後の空白を落とす。 */
const clean = (s: string) =>
  s
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を落とす
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '')
    .trim()

/** セルを数として読む。読めなければ null。 */
export function parseNumber(raw: string): number | null {
  let s = clean(raw).normalize('NFKC').replace(/\s+/g, '')
  if (s === '') return null
  let negative = false
  if (/^\(.*\)$/.test(s)) {
    negative = true
    s = s.slice(1, -1)
  }
  s = s.replace(/^[¥$€£₩]/, '').replace(/[%円]$/, '')
  if (s.startsWith('−')) s = `-${s.slice(1)}`
  if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(s) && !/^[-+]?\.\d+$/.test(s)) return null
  const n = Number(s.replace(/,/g, ''))
  if (!Number.isFinite(n)) return null
  return negative ? -n : n
}

const splitRow = (line: string): string[] => {
  const t = line.trim()
  if (t.includes('|')) {
    const inner = t.replace(/^\|/, '').replace(/\|$/, '')
    // `\|` は、セルの中の縦線。
    return inner.split(/(?<!\\)\|/).map((c) => clean(c.replace(/\\\|/g, '|')))
  }
  if (t.includes('\t')) return t.split('\t').map(clean)
  return t.split(',').map(clean)
}

const isDivider = (line: string) => /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?$/.test(line.trim())

/** ```chart の文を読む。 */
export function parseChart(source: string): ChartParse {
  if (source.length > CHART_LIMITS.sourceChars) return { ok: false, reason: 'too_large' }
  let type: ChartType = 'bar'
  let title = ''
  const rows: string[][] = []
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || isDivider(line)) continue
    const option = /^(type|title|種類|題)\s*[:：]\s*(.*)$/i.exec(line)
    if (option && rows.length === 0) {
      const key = option[1]!.toLowerCase()
      const value = clean(option[2] ?? '')
      if (key === 'type' || key === '種類') {
        const t = TYPE_NAMES[value.toLowerCase()]
        if (!t) return { ok: false, reason: 'unknown_type' }
        type = t
      } else title = clip(value, CHART_LIMITS.titleChars)
      continue
    }
    rows.push(splitRow(line))
  }
  if (rows.length < 2) return { ok: false, reason: rows.length === 0 ? 'empty' : 'no_numbers' }
  const header = rows[0]!
  let dropped = 0
  const width = Math.max(...rows.map((r) => r.length))
  const seriesCount = Math.min(width - 1, CHART_LIMITS.series)
  if (width - 1 > CHART_LIMITS.series) dropped += width - 1 - CHART_LIMITS.series
  const body = rows.slice(1)
  if (body.length > CHART_LIMITS.rows) dropped += body.length - CHART_LIMITS.rows
  const used = body.slice(0, CHART_LIMITS.rows)
  if (seriesCount < 1) return { ok: false, reason: 'no_numbers' }
  // 円は、最初の系列だけを使う（ほかの列は描かない。落とした数に入れる）。
  const drawn = type === 'pie' ? 1 : seriesCount
  if (type === 'pie') dropped += seriesCount - 1
  let skipped = 0
  const series = Array.from({ length: drawn }, (_, i) => ({
    name: clip(header[i + 1] || `${i + 1}`, CHART_LIMITS.labelChars),
    values: used.map((r) => {
      const n = parseNumber(r[i + 1] ?? '')
      // 円は 0 以下を描けない。
      if (n === null || (type === 'pie' && n <= 0)) {
        skipped++
        return null
      }
      return n
    }),
  }))
  if (!series.some((s) => s.values.some((v) => v !== null))) return { ok: false, reason: 'no_numbers' }
  return {
    ok: true,
    chart: {
      type,
      title,
      categoryLabel: clip(header[0] ?? '', CHART_LIMITS.labelChars),
      categories: used.map((r, i) => clip(r[0] || `${i + 1}`, CHART_LIMITS.labelChars)),
      series,
      skipped,
      dropped,
    },
  }
}

/** XML の文字として逃がす（属性の中でも文字の中でも使える）。 */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

export type ChartTheme = 'light' | 'dark'

/** 色（明るい背景・暗い背景で、背景に対して 3:1 以上。WCAG 1.4.11）。 */
const PALETTE: Record<ChartTheme, string[]> = {
  light: ['#111111', '#1d4ed8', '#c2410c', '#15803d', '#7e22ce', '#be123c', '#0e7490', '#4d4d4d'],
  dark: ['#f5f5f5', '#93c5fd', '#fdba74', '#86efac', '#d8b4fe', '#fda4af', '#67e8f9', '#bdbdbd'],
}
const INK: Record<ChartTheme, { text: string; muted: string; grid: string; bg: string }> = {
  light: { text: '#111111', muted: '#525252', grid: '#d4d4d4', bg: '#ffffff' },
  dark: { text: '#f5f5f5', muted: '#bdbdbd', grid: '#404040', bg: '#171717' },
}
/** 線の形（系列ごと）。 */
const DASHES = ['', '6 4', '2 3', '10 3 2 3', '1 4', '8 6', '4 2 1 2', '12 4']
const MARKERS = [
  'circle',
  'square',
  'triangle',
  'diamond',
  'cross',
  'circle-open',
  'square-open',
  'triangle-open',
] as const

export interface ChartPicture {
  svg: string
  width: number
  height: number
  /** 代わりの文字（読み上げ・画像の alt）。 */
  alt: string
  /** 表の形（読み上げ用に、画面が隠した表として出す）。 */
  table: { head: string[]; rows: string[][] }
}

const fmt = (n: number) => {
  const abs = Math.abs(n)
  const digits = abs !== 0 && abs < 1 ? 3 : abs < 100 ? 2 : 0
  return Number(n.toFixed(digits)).toLocaleString('en-US')
}

/** 目盛り（きりのいい数）。 */
function ticks(min: number, max: number, count = 5): number[] {
  if (min === max) {
    max = min + 1
    if (min > 0) min = 0
  }
  const span = max - min
  const raw = span / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const out: number[] = []
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Number(v.toFixed(10)))
  return out
}

function patternDefs(theme: ChartTheme, n: number, bg: string = INK[theme].bg, pre = ''): string {
  const colors = PALETTE[theme]
  const parts: string[] = []
  for (let i = 0; i < n; i++) {
    const c = colors[i % colors.length]!
    const id = `${pre}p${i}`
    // 0: 塗り。1〜: 模様（斜線・点・格子・横線・縦線・逆斜線・粗い点）。
    const body = [
      `<rect width="8" height="8" fill="${c}"/>`,
      `<rect width="8" height="8" fill="${c}"/><path d="M-2 2l4-4M0 8l8-8M6 10l4-4" stroke="${bg}" stroke-width="1.6"/>`,
      `<rect width="8" height="8" fill="${c}"/><circle cx="4" cy="4" r="1.6" fill="${bg}"/>`,
      `<rect width="8" height="8" fill="${c}"/><path d="M0 4h8M4 0v8" stroke="${bg}" stroke-width="1.4"/>`,
      `<rect width="8" height="8" fill="${c}"/><path d="M0 2h8M0 6h8" stroke="${bg}" stroke-width="1.4"/>`,
      `<rect width="8" height="8" fill="${c}"/><path d="M2 0v8M6 0v8" stroke="${bg}" stroke-width="1.4"/>`,
      `<rect width="8" height="8" fill="${c}"/><path d="M-2 6l4 4M0 0l8 8M6 -2l4 4" stroke="${bg}" stroke-width="1.6"/>`,
      `<rect width="8" height="8" fill="${c}"/><circle cx="2" cy="2" r="1.2" fill="${bg}"/><circle cx="6" cy="6" r="1.2" fill="${bg}"/>`,
    ][i % 8]
    parts.push(`<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse">${body}</pattern>`)
  }
  return `<defs>${parts.join('')}</defs>`
}

function marker(kind: (typeof MARKERS)[number], x: number, y: number, color: string, bg: string): string {
  const r = 4
  const open = kind.endsWith('-open')
  const fill = open ? bg : color
  const base = kind.replace('-open', '')
  const stroke = `stroke="${color}" stroke-width="1.8"`
  switch (base) {
    case 'square':
      return `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" fill="${fill}" ${stroke}/>`
    case 'triangle':
      return `<path d="M${x} ${y - r - 1}L${x + r + 1} ${y + r}L${x - r - 1} ${y + r}Z" fill="${fill}" ${stroke}/>`
    case 'diamond':
      return `<path d="M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z" fill="${fill}" ${stroke}/>`
    case 'cross':
      return `<path d="M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}" ${stroke}/>`
    default:
      return `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${stroke}/>`
  }
}

const FONT =
  'system-ui, -apple-system, &quot;Segoe UI&quot;, &quot;Hiragino Sans&quot;, &quot;Noto Sans JP&quot;, sans-serif'

/** 名前の幅の見積もり（全角は2つぶん）。 */
const textWidth = (s: string, size: number) =>
  Array.from(s).reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) <= 0xff ? 0.58 : 1) * size, 0)

/** 言葉（画面の言葉。`@app/editor` は言葉を持たないので、呼ぶ側が渡す）。 */
export interface ChartWords {
  /** 例「棒グラフ」。 */
  typeName(type: ChartType): string
  /** 値の無いセル。 */
  noValue: string
}

const DEFAULT_WORDS: ChartWords = {
  typeName: (t) => (t === 'bar' ? 'Bar chart' : t === 'line' ? 'Line chart' : 'Pie chart'),
  noValue: '—',
}

/**
 * 描き方の追加の指定（TJ-3。スライドの `<bp-chart>`）。**書かなければ、今までと1字も変わらない**（文書・型のスライドのグラフ）。
 * 色は決まった値（`#rrggbb`）で渡す（SVG を絵として使う時に `var()` は解けないため）。形の合わない値は使わない（既定に戻す）。
 */
export interface ChartDrawOptions {
  /** 絵の大きさ（px）。書くと、この大きさに合わせて描く（字の大きさも、大きさに合わせて変わる）。 */
  size?: { width: number; height: number }
  /** 文字・薄い文字・目盛りの線・地・強調の色（`#rrggbb`）。書いた分だけ替える。系列の色と模様は替えない（WCAG 1.4.1）。 */
  ink?: Partial<Record<'text' | 'muted' | 'grid' | 'bg' | 'accent', string>>
  /** 強調する項目の名前（1つ）。合う項目が無ければ何もしない。 */
  highlight?: string
  /** 値のラベルを、棒・点の上に出す（円は、もとから出している）。 */
  values?: boolean
  /** 模様の ID の頭（1つの文書に、グラフを並べて埋め込む時に、ID がぶつからないように）。`[a-z][a-z0-9-]*`、32 字まで。 */
  idPrefix?: string
}

const HEX_COLOR = /^#[0-9a-f]{6}$/
/** 大きさを決めた時の、字の大きさの元にする大きさ（この大きさで、今の字の大きさになる）。 */
const SIZED_BASE = { width: 480, height: 270 } as const
/** 大きさの範囲（スライドの `<bp-chart>` の `w`・`h` と同じ。SPEC_slides_ext_v03 5.3）。 */
export const CHART_SIZE = { minWidth: 80, maxWidth: 1280, minHeight: 60, maxHeight: 720 } as const

const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** グラフを SVG にする。 */
export function chartSvg(
  chart: ChartData,
  theme: ChartTheme = 'light',
  words: ChartWords = DEFAULT_WORDS,
  opts?: ChartDrawOptions,
): ChartPicture {
  const pick = (v: string | undefined, fallback: string) => (v !== undefined && HEX_COLOR.test(v) ? v : fallback)
  const ink = {
    text: pick(opts?.ink?.text, INK[theme].text),
    muted: pick(opts?.ink?.muted, INK[theme].muted),
    grid: pick(opts?.ink?.grid, INK[theme].grid),
    bg: pick(opts?.ink?.bg, INK[theme].bg),
  }
  const colors = PALETTE[theme]
  const accent = pick(opts?.ink?.accent, colors[1]!)
  const pre = opts?.idPrefix !== undefined && /^[a-z][a-z0-9-]{0,31}$/.test(opts.idPrefix) ? opts.idPrefix : ''
  const showValues = opts?.values === true
  const hi = opts?.highlight === undefined ? -1 : chart.categories.indexOf(opts.highlight)
  // 大きさを決めた時: 中は「仮の大きさ」（W × H）で今までと同じ作りで描き、外の大きさに拡げる（字も同じ割合で拡がる）。
  const sized = opts?.size
    ? {
        width: Math.round(clampNum(opts.size.width || 0, CHART_SIZE.minWidth, CHART_SIZE.maxWidth)),
        height: Math.round(clampNum(opts.size.height || 0, CHART_SIZE.minHeight, CHART_SIZE.maxHeight)),
      }
    : null
  const scale = sized
    ? clampNum(Math.min(sized.width / SIZED_BASE.width, sized.height / SIZED_BASE.height), 0.75, 3)
    : 1
  const width = sized ? Number((sized.width / scale).toFixed(2)) : 640
  const fixedH = sized ? Number((sized.height / scale).toFixed(2)) : null
  const titleH = chart.title ? 32 : 8
  const legendItems = chart.type === 'pie' ? [] : chart.series.map((s) => s.name)
  const parts: string[] = []
  let height = 360
  const fill = (k: number) => `url(#${pre}p${k})`

  const table = {
    head: [chart.categoryLabel, ...chart.series.map((s) => s.name)],
    rows: chart.categories.map((c, i) => [
      c,
      ...chart.series.map((s) => {
        const v = s.values[i]
        return v === null || v === undefined ? words.noValue : fmt(v)
      }),
    ]),
  }

  if (chart.type === 'pie') {
    const values = chart.series[0]!.values
    const total = values.reduce<number>((a, v) => a + (v ?? 0), 0)
    const items = chart.categories
      .map((name, i) => ({ name, value: values[i] ?? null, index: i }))
      .filter((x): x is { name: string; value: number; index: number } => x.value !== null)
    height = fixedH ?? Math.max(300, titleH + 40 + items.length * 22)
    const r = fixedH === null ? 120 : Math.max(20, Math.min((height - titleH - 24) / 2, (width - 32) * 0.28))
    const cx = fixedH === null ? 170 : Number((24 + r).toFixed(2))
    const cy = titleH + (height - titleH) / 2
    const lx = fixedH === null ? 330 : Number((cx + r + 32).toFixed(2))
    parts.push(patternDefs(theme, items.length, ink.bg, pre))
    let angle = -Math.PI / 2
    const labels: string[] = []
    items.forEach((item, k) => {
      const share = item.value / total
      const a2 = angle + share * Math.PI * 2
      const large = a2 - angle > Math.PI ? 1 : 0
      // 強調する切れは、外へ少しずらす。
      const off = item.index === hi && items.length > 1 ? 10 : 0
      const mid = (angle + a2) / 2
      const ox = cx + off * Math.cos(mid)
      const oy = cy + off * Math.sin(mid)
      const p = (a: number) => `${(ox + r * Math.cos(a)).toFixed(2)} ${(oy + r * Math.sin(a)).toFixed(2)}`
      const d =
        items.length === 1
          ? `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
          : off
            ? `M${ox.toFixed(2)} ${oy.toFixed(2)}L${p(angle)}A${r} ${r} 0 ${large} 1 ${p(a2)}Z`
            : `M${cx} ${cy}L${p(angle)}A${r} ${r} 0 ${large} 1 ${p(a2)}Z`
      parts.push(`<path d="${d}" fill="${fill(k)}" stroke="${ink.bg}" stroke-width="2"/>`)
      angle = a2
      const ly = titleH + 30 + k * 22
      const pct = `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`
      const bold = item.index === hi ? ' font-weight="700"' : ''
      labels.push(
        `<rect x="${lx}" y="${ly - 11}" width="14" height="14" rx="3" fill="${fill(k)}" stroke="${colors[k % colors.length]}"/>` +
          `<text x="${lx + 22}" y="${ly}" fill="${ink.text}"${bold}>${esc(clip(item.name, 28))}　${esc(pct)}（${esc(fmt(item.value))}）</text>`,
      )
    })
    parts.push(`<g font-size="13" dominant-baseline="middle">${labels.join('')}</g>`)
  } else {
    const all = chart.series.flatMap((s) => s.values.filter((v): v is number => v !== null))
    const lo = Math.min(0, ...all)
    const hiV = Math.max(0, ...all)
    const tk = ticks(lo, hiV)
    const yMin = tk[0]!
    const yMax = tk[tk.length - 1]!
    const legendRows = legendItems.length > 1 ? Math.ceil(legendItems.length / 4) : 0
    const left = 16 + Math.max(...tk.map((v) => textWidth(fmt(v), 12))) + 8
    const right = 16
    // 値のラベルを出す時は、上に1行ぶん空ける。
    const top = titleH + 12 + legendRows * 22 + (showValues ? 14 : 0)
    const longest = Math.max(...chart.categories.map((c) => textWidth(clip(c, 16), 12)))
    const plotW = width - left - right
    const step = plotW / Math.max(1, chart.categories.length)
    const tilt = longest > step - 6
    const bottom = tilt ? Math.min(110, longest * 0.72 + 24) : 34
    const plotH = fixedH === null ? 240 : Math.max(30, fixedH - top - bottom)
    height = fixedH ?? top + 240 + bottom
    const y = (v: number) => top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH
    parts.push(patternDefs(theme, chart.series.length, ink.bg, pre))
    // 強調する項目（棒が1系列の時は棒の色で。ほかは、その項目の帯を薄く敷く）。
    const singleBar = chart.type === 'bar' && chart.series.length === 1
    if (hi >= 0 && !singleBar)
      parts.push(
        `<rect x="${(left + step * hi).toFixed(2)}" y="${top}" width="${step.toFixed(2)}" height="${plotH}" fill="${ink.grid}" fill-opacity="0.5"/>`,
      )
    // 格子と目盛り。
    for (const v of tk) {
      const yy = y(v).toFixed(2)
      parts.push(
        `<line x1="${left}" x2="${width - right}" y1="${yy}" y2="${yy}" stroke="${v === 0 ? ink.muted : ink.grid}" stroke-width="1"/>`,
        `<text x="${left - 8}" y="${yy}" text-anchor="end" dominant-baseline="middle" fill="${ink.muted}" font-size="12">${esc(fmt(v))}</text>`,
      )
    }
    // 項目の名前。
    chart.categories.forEach((c, i) => {
      const x = left + step * (i + 0.5)
      const name = esc(clip(c, 16))
      const strong = i === hi ? ` font-weight="700"` : ''
      const color = i === hi ? ink.text : ink.muted
      parts.push(
        tilt
          ? `<text transform="translate(${x.toFixed(2)} ${top + plotH + 12}) rotate(-40)" text-anchor="end" fill="${color}" font-size="12"${strong}>${name}</text>`
          : `<text x="${x.toFixed(2)}" y="${top + plotH + 20}" text-anchor="middle" fill="${color}" font-size="12"${strong}>${name}</text>`,
      )
    })
    const valueLabels: string[] = []
    if (chart.type === 'bar') {
      const n = chart.series.length
      const groupW = step * 0.72
      const barW = groupW / n
      chart.series.forEach((s, k) => {
        s.values.forEach((v, i) => {
          if (v === null) return
          const x = left + step * i + (step - groupW) / 2 + barW * k
          const y0 = y(Math.max(0, Math.min(v, yMax)))
          const y1 = y(Math.min(0, Math.max(v, yMin)))
          const h = Math.max(1, y1 - y0)
          // 1系列の棒で強調がある時: 強調の棒は強調の色、ほかは薄い文字の色（線の色も同じ）。
          const paint = singleBar && hi >= 0 ? (i === hi ? accent : ink.muted) : null
          parts.push(
            `<rect x="${(x + 1).toFixed(2)}" y="${y0.toFixed(2)}" width="${Math.max(1, barW - 2).toFixed(2)}" height="${h.toFixed(2)}" rx="${Math.min(4, barW / 4).toFixed(2)}" fill="${paint ?? fill(k)}" stroke="${paint ?? colors[k % colors.length]}" stroke-width="1"/>`,
          )
          if (showValues)
            valueLabels.push(
              `<text x="${(x + barW / 2).toFixed(2)}" y="${(v < 0 ? y1 + 13 : y0 - 5).toFixed(2)}" text-anchor="middle" fill="${ink.text}" font-size="11"${i === hi ? ' font-weight="700"' : ''}>${esc(fmt(v))}</text>`,
            )
        })
      })
    } else {
      chart.series.forEach((s, k) => {
        const color = colors[k % colors.length]!
        // 値の無い所で線を切る。
        let d = ''
        let pen = false
        const dots: string[] = []
        s.values.forEach((v, i) => {
          if (v === null) {
            pen = false
            return
          }
          const x = (left + step * (i + 0.5)).toFixed(2)
          const yy = y(v).toFixed(2)
          d += `${pen ? 'L' : 'M'}${x} ${yy}`
          pen = true
          dots.push(marker(MARKERS[k % MARKERS.length]!, Number(x), Number(yy), color, ink.bg))
          if (showValues)
            valueLabels.push(
              `<text x="${x}" y="${(Number(yy) - 9).toFixed(2)}" text-anchor="middle" fill="${ink.text}" font-size="11"${i === hi ? ' font-weight="700"' : ''}>${esc(fmt(v))}</text>`,
            )
        })
        const dash = DASHES[k % DASHES.length]
        if (d)
          parts.push(
            `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`,
          )
        parts.push(...dots)
      })
    }
    parts.push(...valueLabels)
    // 凡例（系列が2つ以上）。
    if (legendRows > 0) {
      const colW = (width - 32) / 4
      legendItems.forEach((name, k) => {
        const lx = 16 + (k % 4) * colW
        const ly = titleH + 12 + Math.floor(k / 4) * 22
        const color = colors[k % colors.length]!
        const swatch =
          chart.type === 'bar'
            ? `<rect x="${lx}" y="${ly - 7}" width="14" height="14" rx="3" fill="${fill(k)}" stroke="${color}"/>`
            : `<line x1="${lx - 2}" x2="${lx + 16}" y1="${ly}" y2="${ly}" stroke="${color}" stroke-width="2.4"${DASHES[k % DASHES.length] ? ` stroke-dasharray="${DASHES[k % DASHES.length]}"` : ''}/>${marker(MARKERS[k % MARKERS.length]!, lx + 7, ly, color, ink.bg)}`
        parts.push(
          `${swatch}<text x="${lx + 22}" y="${ly}" dominant-baseline="middle" fill="${ink.text}" font-size="12">${esc(clip(name, 18))}</text>`,
        )
      })
    }
  }
  const title = chart.title
    ? `<text x="16" y="22" fill="${ink.text}" font-size="16" font-weight="600">${esc(chart.title)}</text>`
    : ''
  const alt = chartAlt(chart, words)
  const vbH = Math.ceil(height)
  const outW = sized ? sized.width : width
  const outH = sized ? sized.height : vbH
  // 大きさを決めた時は、仮の大きさの全体を見せる（小数のまま）。外の箱に行の隙間を作らないよう、block にする。
  const viewBox = sized ? `0 0 ${width} ${fixedH}` : `0 0 ${width} ${vbH}`
  const extra = sized ? ' style="display:block"' : ''
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="${viewBox}" role="img" font-family="${FONT}"${extra}>` +
    `<title>${esc(alt)}</title>` +
    `${title}${parts.join('')}</svg>`
  return { svg, width: outW, height: outH, alt, table }
}

/** 代わりの文字（短く。全部の数は表で読める）。 */
export function chartAlt(chart: ChartData, words: ChartWords = DEFAULT_WORDS): string {
  const head = [words.typeName(chart.type), chart.title].filter(Boolean).join(': ')
  const series = chart.type === 'pie' ? '' : ` (${chart.series.map((s) => s.name).join(', ')})`
  const first = chart.categories.slice(0, 3).join(', ')
  const more = chart.categories.length > 3 ? ', …' : ''
  return clip(`${head}${series}. ${chart.categories.length}: ${first}${more}`, 300)
}
