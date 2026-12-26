// HTML のスライドの微調整、その2（TJ-5。SPEC_slides_ext_v03 の 4.3〜4.5・5.2・7.3）の純粋な関数。React も Yjs も使わない。
//
// - できること（4.3）: 色・文字の大きさ、順、複製・消す。できない時の理由。
// - 色（5.2）: テーマの5色（`var(--bp-…)`。先に並べる）と `#rrggbb`。
// - 順（5.2）: `z-index`。重なっている兄弟の中で1つ上・下の数（一番前・一番後ろは端の外）。位置が `static` の時だけ
//   `position: relative` も書く。**`position: absolute` は、どの操作も書かない**（流れから外れて並びが崩れる。5.2）。
// - 「指定を消す」（4.5）: インラインの宣言を消すだけ（`position` は `relative` の時だけ。`absolute` は消さない）。
// - 足す（4.4）: 決まった文字の要素を、ソースの末尾（一番外）に丸ごと入れる。一番外の釣り合いが取れていない時は入れない。
// - グラフの数字（7.3）: `<bp-chart>` の中身を入れ替える（読めるグラフの文の時だけ。`&`・`<`・`>` は参照にする）。
import type { ElBox } from '@app/content/slide/protocol'
import {
  ADJUST_LIMITS,
  markedTags,
  parseStyleDecls,
  readStrictOpenTag,
  type TagChange,
  type TextEdit,
  walkHtml,
} from '@app/shared'
import {
  BP_CHART_DEFAULT_SIZE,
  bpChartSource,
  countBpCharts,
  findBpCharts,
  MAX_BP_CHARTS,
  readBpChart,
} from '@app/slides'

// ---------------------------------------------------------------------------------------------------------------------
// できること（4.3）

/** 色・文字の大きさを直せるか（`<svg>`・`<bp-chart>` は直さない。グラフは数字を板で直す）。 */
export const canColor = (b: ElBox, name: string) => b.n === 1 && name !== 'svg' && name !== 'bp-chart'
/** 文字の大きさは、直に文字を持つ要素にだけ出す（5.2）。 */
export const canFontSize = (b: ElBox, name: string) => canColor(b, name) && b.txt
/** 順・複製・消す（表の中の行とセルはできない）。 */
export const canArrange = (b: ElBox) => b.n === 1 && b.d !== 'cell'

// ---------------------------------------------------------------------------------------------------------------------
// 今のインラインの値

/** 開きタグの今の値（インラインの宣言の最後の値・属性）。 */
export interface TagState {
  name: string
  /** インラインの宣言（同じ名前は最後のもの）。`style` が読めなければ null。 */
  decls: Record<string, string> | null
  /** `alt` の値（参照は解かない）。無ければ null。 */
  alt: string | null
  /** `w`・`h` の属性があるか（`<bp-chart>` の大きさ）。 */
  chartSize: boolean
}

/** `at`（`<`）の開きタグを厳しく読む。読めなければ null。 */
export function readTagState(src: string, at: number): TagState | null {
  const tag = readStrictOpenTag(src, at)
  if (!tag) return null
  const style = tag.attrs.find((a) => a.name === 'style')
  const parsed = style ? parseStyleDecls(style.value ?? '') : []
  let decls: Record<string, string> | null = null
  if (parsed) {
    decls = {}
    for (const d of parsed) decls[d.name] = d.value
  }
  const alt = tag.attrs.find((a) => a.name === 'alt')
  return {
    name: tag.name,
    decls,
    alt: alt ? (alt.value ?? '') : null,
    chartSize: tag.attrs.some((a) => a.name === 'w' || a.name === 'h'),
  }
}

/** 参照を解く（`alt` の欄に見せる。よく使うものと数の参照）。 */
export function decodeAttr(s: string): string {
  if (!s.includes('&')) return s
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]+);/g, (all, ref: string) => {
    if (ref[0] === '#') {
      const n = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10)
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all
    }
    return named[ref] ?? all
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// 色・文字の大きさ（5.2）

export type ColorProp = 'color' | 'background-color' | 'border-color'
export const COLOR_PROPS: readonly ColorProp[] = ['color', 'background-color', 'border-color']
/** テーマの色（先に並べる。5.2）。 */
export const THEME_COLORS = ['bg', 'text', 'muted', 'accent', 'on-accent'] as const
export type ThemeColor = (typeof THEME_COLORS)[number]
export const themeColorValue = (c: ThemeColor) => `var(--bp-${c})`

/** 色の欄に打たれた値を、書ける形（`#rrggbb` の小文字）にする。読めなければ null。 */
export function colorValue(raw: string): string | null {
  const v = raw.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(v)) return v
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v)
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : null
}

export const colorChange = (prop: ColorProp, value: string): TagChange => ({ style: { [prop]: value } })

/** 文字の大きさ（8〜400 px。小数は1けた）。範囲の外は null。 */
export function fontSizeChange(px: number): TagChange | null {
  if (!Number.isFinite(px)) return null
  const r = Math.round(px * 10) / 10
  if (r < ADJUST_LIMITS.fontMin || r > ADJUST_LIMITS.fontMax) return null
  return { style: { 'font-size': `${r}px` } }
}

// ---------------------------------------------------------------------------------------------------------------------
// 順（5.2）

export type OrderMove = 'forward' | 'front' | 'backward' | 'back'
export const ORDER_MOVES: readonly OrderMove[] = ['forward', 'backward', 'front', 'back']

const overlaps = (a: ElBox, b: ElBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const zOf = (b: ElBox) => b.z ?? 0
const clampZ = (z: number) => Math.min(ADJUST_LIMITS.zMax, Math.max(ADJUST_LIMITS.zMin, z))

/**
 * 順を変えた後の `z-index`。相手は、同じ親（`up`）で、箱が重なっている兄弟（見えない・印が重なる物を除く）。
 * 上 = `z` が大きい、または同じ `z` でソースの後ろ。「前へ」は上の中の一番下の1つ上、「一番前」は上の全部の1つ上。
 * 後ろも同じ。相手が無い（もう端にいる）時は null（何もしない）。
 */
export function orderZ(items: readonly ElBox[], el: number, move: OrderMove): number | null {
  const me = items.find((b) => b.el === el)
  if (!me) return null
  const cur = zOf(me)
  const peers = items.filter(
    (b) => b.el !== el && b.up === me.up && b.n === 1 && b.d !== 'none' && b.w > 0 && b.h > 0 && overlaps(b, me),
  )
  const above = peers.filter((b) => zOf(b) > cur || (zOf(b) === cur && b.el > el)).map(zOf)
  const below = peers.filter((b) => zOf(b) < cur || (zOf(b) === cur && b.el < el)).map(zOf)
  let z: number
  if (move === 'forward' || move === 'front') {
    if (above.length === 0) return null
    z = move === 'forward' ? Math.min(...above) + 1 : Math.max(...above) + 1
  } else {
    if (below.length === 0) return null
    z = move === 'backward' ? Math.max(...below) - 1 : Math.min(...below) - 1
  }
  z = clampZ(z)
  return z === cur && me.z !== null ? null : z
}

/**
 * 中（子孫）に `position: absolute` の要素があるか。あれば、この要素に `position` を足したり消したりすると、
 * 子の位置の基準が変わって子が跳ぶ。
 */
export function absInside(items: readonly ElBox[], box: ElBox): boolean {
  const inside = new Set(box.inside)
  return items.some((b) => inside.has(b.el) && b.pos === 'absolute')
}

/**
 * 順の変更（位置が `static` の時だけ `position: relative` も。`absolute` は書かない）。中に `absolute` の子がある
 * `static` の要素は、呼ぶ側で断る（`absInside`）。
 */
export function orderChange(box: ElBox, z: number): TagChange {
  const style: Record<string, string> = { 'z-index': String(z) }
  if (box.pos === 'static') style.position = 'relative'
  return { style }
}

// ---------------------------------------------------------------------------------------------------------------------
// 「指定を消す」（4.5）

export type ClearKind = 'move' | 'size' | 'look' | 'order'
export const CLEAR_KINDS: readonly ClearKind[] = ['move', 'size', 'look', 'order']

/**
 * 消す変更。インラインに無ければ null（押せない）。`box-sizing`・`flex` は、大きさと一緒に書いた値（`border-box`・`none`）
 * の時だけ消す。`position` は、`relative` で、`z-index` と一緒にある時だけ消す（`absolute` は消さない）。
 * `keepPosition`（中に `absolute` の子がある時）は `position` を残し、`z-index` だけ消す。
 */
export function clearChange(kind: ClearKind, state: TagState, keepPosition = false): TagChange | null {
  const d = state.decls
  if (!d) return null
  const has = (n: string) => Object.hasOwn(d, n)
  const style: Record<string, null> = {}
  const attrs: Record<string, null> = {}
  if (kind === 'move') {
    if (has('translate')) style.translate = null
  } else if (kind === 'size') {
    for (const n of ['width', 'height'] as const) if (has(n)) style[n] = null
    if (Object.keys(style).length > 0) {
      if (d['box-sizing'] === 'border-box') style['box-sizing'] = null
      if (d.flex === 'none') style.flex = null
    }
    // グラフの大きさは属性（5.2）。
    if (state.name === 'bp-chart' && state.chartSize) {
      attrs.w = null
      attrs.h = null
    }
  } else if (kind === 'look') {
    for (const n of ['color', 'background-color', 'border-color', 'font-size']) if (has(n)) style[n] = null
  } else if (has('z-index')) {
    style['z-index'] = null
    if (d.position === 'relative' && !keepPosition) style.position = null
  }
  const out: TagChange = {}
  if (Object.keys(style).length > 0) out.style = style
  if (Object.keys(attrs).length > 0) out.attrs = attrs
  return out.style || out.attrs ? out : null
}

// ---------------------------------------------------------------------------------------------------------------------
// 足す（4.4）

export type AddKind = 'text' | 'rect' | 'circle' | 'hline' | 'vline' | 'image' | 'chart'
export const ADD_KINDS: readonly AddKind[] = ['text', 'rect', 'circle', 'hline', 'vline', 'image', 'chart']

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
/** 添付の ID の形（`attachment:` の後）。 */
const ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * 足す要素の文字（位置と大きさは仮の既定。スライドは 1280×720）。`style` は 8.2 の小さな文法で読める形
 * （足した直後に動かせるように。left・top は px）。
 */
export function addTemplate(
  kind: AddKind,
  opts: { text?: string; imageId?: string; chart?: string } = {},
): string | null {
  const box = (l: number, t: number, w: number, h: number, more: string) =>
    `<div style="position: absolute; left: ${l}px; top: ${t}px; width: ${w}px; height: ${h}px; ${more}"></div>`
  switch (kind) {
    case 'text':
      // lint-tokens-ignore: スライドの中身（1280×720 の枠の HTML）へ書く値で、画面の部品の値ではない
      return `<div style="position: absolute; left: 480px; top: 320px; width: 320px; font-size: 28px;">${esc(opts.text ?? '')}</div>`
    case 'rect':
      return box(520, 280, 240, 160, 'background-color: var(--bp-accent); border-radius: var(--bp-radius);')
    case 'circle':
      // lint-tokens-ignore: スライドの中身へ書く丸（画面の部品の丸みではない）
      return box(560, 280, 160, 160, 'background-color: var(--bp-accent); border-radius: 50%;')
    case 'hline':
      return box(440, 358, 400, 4, 'background-color: var(--bp-text);')
    case 'vline':
      return box(638, 200, 4, 320, 'background-color: var(--bp-text);')
    case 'image':
      if (!opts.imageId || !ATTACHMENT_ID.test(opts.imageId)) return null
      return `<img src="attachment:${escAttr(opts.imageId)}" alt="" style="position: absolute; left: 400px; top: 160px; width: 480px;">`
    case 'chart': {
      const { w, h } = BP_CHART_DEFAULT_SIZE
      return `<bp-chart w="${w}" h="${h}" style="position: absolute; left: ${(1280 - w) / 2}px; top: ${(720 - h) / 2}px;">\n${esc(opts.chart ?? '')}\n</bp-chart>`
    }
  }
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
  'param',
])

/**
 * 一番外のタグが釣り合っているか（末尾に足しても、どこかの要素の中に入り込まないか）。開きと閉じを厳しく数える
 * （閉じを省ける要素の省略・HTML の要素の `/>`・閉じていない生の文字・注釈も、釣り合っていないとする）。
 */
export function outerBalanced(src: string): boolean {
  // 閉じていない注釈・`<!…>` は、後ろを飲み込む。
  const lastOpen = src.lastIndexOf('<!--')
  if (lastOpen >= 0 && src.indexOf('-->', lastOpen + 4) < 0) return false
  const stack: string[] = []
  let ok = true
  walkHtml(
    src,
    () => undefined,
    (t) => {
      if (t.name === '') return undefined
      if (t.end > src.length || src[t.end - 1] !== '>') {
        ok = false
        return true
      }
      if (t.closing) {
        if (stack[stack.length - 1] !== t.name) {
          ok = false
          return true
        }
        stack.pop()
        return undefined
      }
      if (t.rawEnd !== undefined) {
        if (!t.rawClosed) ok = false
        return ok ? undefined : true
      }
      if (t.foreign || t.name === 'svg' || t.name === 'math') {
        if (!t.selfClose) stack.push(t.name)
        return undefined
      }
      if (VOID.has(t.name)) return undefined
      if (t.selfClose) {
        ok = false
        return true
      }
      stack.push(t.name)
      return undefined
    },
  )
  return ok && stack.length === 0
}

export type AppendPlan = { ok: true; edit: TextEdit; next: string; el: number } | { ok: false; reason: 'unbalanced' }

/** ソースの末尾に要素を足す差と、足した要素の印の番号。 */
export function planAppend(src: string, html: string): AppendPlan {
  if (!outerBalanced(src)) return { ok: false, reason: 'unbalanced' }
  const lead = src === '' || src.endsWith('\n') ? '' : '\n'
  const at = src.length + lead.length
  const insert = `${lead}${html}\n`
  const next = src + insert
  const el = markedTags(next).findIndex((t) => t.start === at)
  if (el < 0) return { ok: false, reason: 'unbalanced' }
  return { ok: true, edit: { from: src.length, to: src.length, insert }, next, el }
}

/** 足すと、1枚のグラフが上限を越えるか（5.3）。`adding` は足す文字。 */
export const tooManyCharts = (src: string, adding: string) =>
  countBpCharts(adding) > 0 && countBpCharts(src) + countBpCharts(adding) > MAX_BP_CHARTS

// ---------------------------------------------------------------------------------------------------------------------
// グラフの数字（7.3）

/** `at`（`<bp-chart` の `<`）のグラフの、今の文。閉じていなければ null。 */
export function chartTextAt(src: string, at: number): string | null {
  const b = findBpCharts(src).find((c) => c.start === at)
  return b?.closed ? bpChartSource(b.body).replace(/^\n/, '').replace(/\n$/, '') : null
}

export type ChartPlan = { ok: true; edit: TextEdit } | { ok: false; reason: 'chart' | 'anchor' }

/**
 * グラフの中身を、打った文に入れ替える差。入れ替えた後の塊を、TJ-3 の読み方（`readBpChart`）で読めない時は入れない
 * （文が読めない・強調の行が無くなる、など。5.2）。塊が閉じていない時も入れない。
 */
export function planChartText(src: string, at: number, text: string): ChartPlan {
  const b = findBpCharts(src).find((c) => c.start === at)
  if (!b?.closed) return { ok: false, reason: 'anchor' }
  const body = text.replace(/\r\n?/g, '\n').trim()
  const insert = `\n${esc(body)}\n`
  const next = src.slice(0, b.bodyStart) + insert + src.slice(b.bodyEnd)
  const after = findBpCharts(next).find((c) => c.start === at)
  if (body === '' || !after || !readBpChart(after).ok) return { ok: false, reason: 'chart' }
  return { ok: true, edit: { from: b.bodyStart, to: b.bodyEnd, insert } }
}
