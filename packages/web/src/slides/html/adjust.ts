// HTML のスライドの微調整の、本体の側の決まり（TJ-4。SPEC_slides_ext_v03 の 4.1〜4.3・5.2）。React を使わない。
//
// - 選べる要素（4.3）: 印が1つの DOM 要素に付いていて（`n === 1`）、インラインの箱でなく、描かれている（`d !== 'none'`）もの。
// - 動かせる・大きさを変えられる要素: 選べる要素のうち、表の中でなく（`d !== 'cell'`）、祖先に回転・ゆがみが無く（`sx`・`sy` が
//   正）、`style` が小さな文法で読め、元の位置が読めるもの。できなければ理由（`CannotReason`）を返し、画面は「この要素は画面では
//   動かせません。ソースの欄か AI で直してください」と出す。
// - **元の値は、始めた時に1回だけ写し取る**（`grabOf`。5.2）。その後の `preview`・書く値は、写した値と、そこからの差だけで作る
//   （`preview` の後に来る `layout` を元にしない。量が積み上がらない）。
// - 書く宣言（5.2）: 動かす = `translate: Xpx Ypx`（自由に置いた物は `left`・`top`）。大きさ = `width`・`height` と
//   `box-sizing: border-box`、親が flex で並ぶ向きの長さなら `flex: none`。左・上の取っ手は位置も一緒に書く。
//   **`position: absolute` は書かない**（流れの中の要素を外さない）。
// - 数は、見えている箱（スライドの座標）で受け、祖先の拡大で割ってから書く。範囲は 5.2（`ADJUST_LIMITS`）で丸める。
// - 続けて押したキーは、300 ms 静かになった時・選びが変わった時・焦点が外れた時に1回だけ書く（`createAdjustSession`）。
import { type ElBox, SLIDE_ADJUST_LIMITS, type SlidePreviewSet } from '@app/content/slide/protocol'
import { ADJUST_LIMITS, adjustPx, type MarkedTag, parseStyleDecls, readStrictOpenTag, walkHtml } from '@app/shared'
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '@app/slides'

/** 続けて押したキーを書くまでの静かな間（4.2）。 */
export const ADJUST_QUIET_MS = 300
/** 要素の名前に使う、中の文字の長さ（4.2）。 */
export const NAME_TEXT_MAX = 40

/** 見えている箱（スライドの座標）。 */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type CannotReason =
  /** インライン・表の中・描かれていない */
  | 'kind'
  /** 祖先に回転・ゆがみ */
  | 'rotated'
  /** 印が2つ以上の DOM 要素に付いた・401 個め以降 */
  | 'many'
  /** `style` が読めない・元の位置が読めない */
  | 'style'

/** 選べるか（4.3）。 */
export const isSelectable = (b: ElBox) =>
  b.n === 1 && b.el < SLIDE_ADJUST_LIMITS.els && b.d !== 'inline' && b.d !== 'none'

/**
 * 枠がまだ配置していない時の箱か（全部が 0×0 の位置 0）。別サイトの枠では、最初の描きの直後の `layout` がこうなることがある
 * （本番で見た）。この箱で選ぶと位置も大きさも 0 になるので、測り直しを頼む。
 */
export const unmeasured = (items: readonly ElBox[]) =>
  items.length > 0 && items.every((b) => b.w === 0 && b.h === 0 && b.x === 0 && b.y === 0)

/** 測り直しを頼む回数と、最初の待ち（回ごとに倍）。 */
export const REMEASURE_TRIES = 8
export const REMEASURE_MS = 100

export interface Remeasure {
  /** 枠の layout を受けた。全部 0×0 なら、待って `ask(seq)` を呼ぶ。回数は描き（seq）ごとに数え直す。 */
  layout(seq: number, items: readonly ElBox[]): void
  /** 待ちを止める（人が仮の見た目を当てた時。測り直しの preview(null) で消さないため）。 */
  cancel(): void
}

/** 枠がまだ配置していない箱（全部 0×0）の時に、測り直しを頼む（`ask` は仮の見た目を消し、枠が layout を送り直す）。 */
export function createRemeasure(
  ask: (seq: number) => void,
  timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout },
): Remeasure {
  let timer: ReturnType<typeof setTimeout> | null = null
  let tries = 0
  let lastSeq: number | null = null
  const cancel = () => {
    if (timer !== null) timers.clear(timer)
    timer = null
  }
  return {
    layout(seq, items) {
      cancel()
      if (seq !== lastSeq) {
        lastSeq = seq
        tries = 0
      }
      if (!unmeasured(items)) {
        tries = 0
        return
      }
      if (tries >= REMEASURE_TRIES) return
      const wait = REMEASURE_MS * 2 ** tries
      tries += 1
      timer = timers.set(() => {
        timer = null
        ask(seq)
      }, wait)
    },
    cancel,
  }
}

/** 動かせない理由（無ければ null）。`style` の読みは `grabOf` が見る。 */
export function cannotMove(b: ElBox): CannotReason | null {
  if (b.n !== 1 || b.el >= SLIDE_ADJUST_LIMITS.els) return 'many'
  if (b.d !== 'block') return 'kind'
  if (!(b.sx > 0) || !(b.sy > 0)) return 'rotated'
  return null
}

/** 開きタグのインラインの `style` から読んだ、動かす元の値。 */
export interface InlineStyle {
  /** インラインの `translate`（無ければ null。px 2つでなければ 'bad'）。 */
  translate: [number, number] | null | 'bad'
  /** 自由に置いた物（`position: absolute` と px の `left`・`top` の両方）なら、その値。 */
  free: { left: number; top: number } | null
}

const PX = /^(-?\d+(?:\.\d+)?)px$/
const TRANSLATE = /^(-?\d+(?:\.\d+)?)px[ \t\n\f\r]+(-?\d+(?:\.\d+)?)px$/

/** 開きタグ（`at` は `<`）のインラインの `style` を読む。タグや `style` が読めなければ null（画面では直せない）。 */
export function readInline(src: string, at: number): InlineStyle | null {
  const tag = readStrictOpenTag(src, at)
  if (!tag) return null
  // HTML は最初の `style` を使う。
  const attr = tag.attrs.find((a) => a.name === 'style')
  const decls = attr ? parseStyleDecls(attr.value ?? '') : []
  if (!decls) return null
  const last = (name: string) => {
    let v: string | null = null
    for (const d of decls) if (d.name === name) v = d.value
    return v
  }
  let translate: InlineStyle['translate'] = null
  const tv = last('translate')
  if (tv !== null) {
    const m = TRANSLATE.exec(tv)
    translate = m ? [Number(m[1]), Number(m[2])] : tv === 'none' ? null : 'bad'
  }
  const pos = last('position')
  const l = PX.exec(last('left') ?? '')
  const t = PX.exec(last('top') ?? '')
  const free = pos === 'absolute' && l && t ? { left: Number(l[1]), top: Number(t[1]) } : null
  return { translate, free }
}

/** 始めた時に写し取った、元の値（5.2）。 */
export interface Grab {
  /** 写した描きの番号（書き戻しの覚えは、この描きのものを使う）。 */
  seq: number
  el: number
  /** 見えている箱。 */
  box: Rect
  /** 並びの上の大きさ（border-box）。 */
  lw: number
  lh: number
  sx: number
  sy: number
  pf: ElBox['pf']
  /** `<bp-chart>`（大きさは属性の `w`・`h` に書く。5.2）。 */
  chart: boolean
  base: { kind: 'translate'; x: number; y: number } | { kind: 'free'; left: number; top: number }
}

/** 元の値を写し取る。動かせなければ理由。 */
export function grabOf(
  seq: number,
  b: ElBox,
  inline: InlineStyle | null,
  chart = false,
): Grab | { reason: CannotReason } {
  const cannot = cannotMove(b)
  if (cannot) return { reason: cannot }
  if (!inline) return { reason: 'style' }
  let base: Grab['base']
  if (inline.free) base = { kind: 'free', ...inline.free }
  else {
    const tr = inline.translate === null ? b.tr : inline.translate === 'bad' ? null : inline.translate
    if (!tr) return { reason: 'style' }
    base = { kind: 'translate', x: tr[0], y: tr[1] }
  }
  return {
    seq,
    el: b.el,
    box: { x: b.x, y: b.y, w: b.w, h: b.h },
    lw: b.lw,
    lh: b.lh,
    sx: b.sx,
    sy: b.sy,
    pf: b.pf,
    chart,
    base,
  }
}

/** 何を変えたか（片方だけ変えた時は、その片方だけ書く）。 */
export interface Changed {
  pos: boolean
  w: boolean
  h: boolean
}

/** 仮の見た目と、書く宣言（同じ数）。 */
export interface AdjustPlan {
  set: SlidePreviewSet
  style: Record<string, string>
  /** 書く属性（`<bp-chart>` の `w`・`h`。整数で範囲の中）。 */
  attrs: Record<string, string>
  /** 範囲で丸めた後の、見えている箱（読み上げ・数字の欄）。 */
  rect: Rect
}

const L = ADJUST_LIMITS
/** `<bp-chart>` の `w`・`h` の範囲（5.2。shared の html-tags.ts の ATTR_OK と同じ）。 */
export const CHART_SIZE = { w: [80, 1280], h: [60, 720] } as const
const round1 = (n: number) => {
  const r = Math.round(n * 10) / 10
  return Object.is(r, -0) ? 0 : r
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** 見えている長さを、並びの上の長さ（書く数）に直す。 */
function localSize(visible: number, startVisible: number, startLocal: number, scale: number) {
  if (startVisible > 0 && startLocal > 0) return (startLocal * visible) / startVisible
  return startLocal + (visible - startVisible) / scale
}

/** 写した元の値と、行き先の箱（見えている箱）から、仮の見た目と書く宣言を作る。 */
export function planAdjust(g: Grab, target: Rect, changed: Changed): AdjustPlan {
  const set: SlidePreviewSet = {}
  const style: Record<string, string> = {}
  const attrs: Record<string, string> = {}
  const rect = { ...g.box }
  let w = g.lw
  let h = g.lh
  if (changed.w) {
    w = g.chart
      ? Math.round(clamp(localSize(target.w, g.box.w, g.lw, g.sx), CHART_SIZE.w[0], CHART_SIZE.w[1]))
      : round1(clamp(localSize(target.w, g.box.w, g.lw, g.sx), L.sizeMin, L.sizeMax))
    set.width = w
    if (g.chart) attrs.w = String(w)
    else style.width = adjustPx(w)
    rect.w = g.lw > 0 ? (g.box.w * w) / g.lw : g.box.w + (w - g.lw) * g.sx
  }
  if (changed.h) {
    h = g.chart
      ? Math.round(clamp(localSize(target.h, g.box.h, g.lh, g.sy), CHART_SIZE.h[0], CHART_SIZE.h[1]))
      : round1(clamp(localSize(target.h, g.box.h, g.lh, g.sy), L.sizeMin, L.sizeMax))
    set.height = h
    if (g.chart) attrs.h = String(h)
    else style.height = adjustPx(h)
    rect.h = g.lh > 0 ? (g.box.h * h) / g.lh : g.box.h + (h - g.lh) * g.sy
  }
  if ((changed.w || changed.h) && !g.chart) {
    style['box-sizing'] = 'border-box'
    if ((changed.w && g.pf === 'row') || (changed.h && g.pf === 'col')) style.flex = 'none'
  }
  if (changed.pos) {
    const dx = (target.x - g.box.x) / g.sx
    const dy = (target.y - g.box.y) / g.sy
    if (g.base.kind === 'free') {
      const left = round1(clamp(g.base.left + dx, L.posMin, L.posMax))
      const top = round1(clamp(g.base.top + dy, L.posMin, L.posMax))
      set.left = left
      set.top = top
      style.left = adjustPx(left)
      style.top = adjustPx(top)
      rect.x = g.box.x + (left - g.base.left) * g.sx
      rect.y = g.box.y + (top - g.base.top) * g.sy
    } else {
      const x = round1(clamp(g.base.x + dx, -L.translate, L.translate))
      const y = round1(clamp(g.base.y + dy, -L.translate, L.translate))
      set.translate = [x, y]
      style.translate = `${adjustPx(x)} ${adjustPx(y)}`
      rect.x = g.box.x + (x - g.base.x) * g.sx
      rect.y = g.box.y + (y - g.base.y) * g.sy
    }
  }
  return { set, style, attrs, rect }
}

/** 取っ手（8つ）。 */
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** 取っ手を (dx, dy) 引いた後の箱と、変えたもの。`ratio` で縦横の比を保つ。`min` は見えている箱の最小。 */
export function resizeRect(
  start: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  ratio: boolean,
  min: { w: number; h: number } = { w: 1, h: 1 },
): { rect: Rect; changed: Changed } {
  const west = handle.includes('w')
  const east = handle.includes('e')
  const north = handle.includes('n')
  const south = handle.includes('s')
  let w = start.w + (east ? dx : west ? -dx : 0)
  let h = start.h + (south ? dy : north ? -dy : 0)
  let cw = east || west
  let ch = north || south
  if (ratio && start.w > 0 && start.h > 0) {
    const r = start.w / start.h
    if (cw && ch) {
      if (Math.abs(w / start.w) >= Math.abs(h / start.h)) h = w / r
      else w = h * r
    } else if (cw) {
      h = w / r
      ch = true
    } else {
      w = h * r
      cw = true
    }
  }
  w = Math.max(min.w, w)
  h = Math.max(min.h, h)
  const x = west ? start.x + start.w - w : start.x
  const y = north ? start.y + start.h - h : start.y
  return { rect: { x, y, w, h }, changed: { pos: x !== start.x || y !== start.y, w: cw, h: ch } }
}

/** スライドへの揃え（4.2）。 */
export type Align = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'
export const ALIGNS: readonly Align[] = ['left', 'center', 'right', 'top', 'middle', 'bottom']

export function alignRect(r: Rect, a: Align): Rect {
  switch (a) {
    case 'left':
      return { ...r, x: 0 }
    case 'center':
      return { ...r, x: (SLIDE_WIDTH - r.w) / 2 }
    case 'right':
      return { ...r, x: SLIDE_WIDTH - r.w }
    case 'top':
      return { ...r, y: 0 }
    case 'middle':
      return { ...r, y: (SLIDE_HEIGHT - r.h) / 2 }
    case 'bottom':
      return { ...r, y: SLIDE_HEIGHT - r.h }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 要素の名前（4.2。本体がソースから作る。枠の言う文字は使わない）

/** 名前の種類（辞書のキー `slides.html.adjust.kind.<kind>`）。 */
export type ElementKind =
  | 'heading'
  | 'paragraph'
  | 'image'
  | 'list'
  | 'item'
  | 'table'
  | 'cell'
  | 'chart'
  | 'figure'
  | 'link'
  | 'box'

export function elementKind(name: string): ElementKind {
  if (/^h[1-6]$/.test(name)) return 'heading'
  switch (name) {
    case 'p':
    case 'blockquote':
      return 'paragraph'
    case 'img':
    case 'picture':
    case 'video':
      return 'image'
    case 'ul':
    case 'ol':
    case 'dl':
      return 'list'
    case 'li':
    case 'dt':
    case 'dd':
      return 'item'
    case 'table':
      return 'table'
    case 'tr':
    case 'td':
    case 'th':
    case 'thead':
    case 'tbody':
    case 'tfoot':
    case 'caption':
      return 'cell'
    case 'bp-chart':
      return 'chart'
    case 'svg':
    case 'figure':
    case 'math':
      return 'figure'
    case 'a':
      return 'link'
    default:
      return 'box'
  }
}

const VOID_TAGS = new Set([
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
])

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })

/** 印つきの開きタグごとの、中の文字の頭（空白をまとめて `NAME_TEXT_MAX` 字まで）。1回の歩きで求める。 */
export function elementTexts(src: string, tags: readonly MarkedTag[], max = SLIDE_ADJUST_LIMITS.els): string[] {
  const out: string[] = tags.slice(0, max).map(() => '')
  const byStart = new Map<number, MarkedTag>()
  for (const t of tags) if (t.el < max) byStart.set(t.start, t)
  /** 開いている要素（名前と、印があれば番号）。 */
  const stack: Array<{ name: string; el: number | null }> = []
  walkHtml(
    src,
    (start, end) => {
      const text = decode(src.slice(start, end))
      if (text.trim() === '') return undefined
      for (const s of stack) {
        if (s.el === null) continue
        const cur = out[s.el] as string
        if (cur.length >= NAME_TEXT_MAX) continue
        out[s.el] = `${cur} ${text}`.replace(/\s+/g, ' ').trimStart().slice(0, NAME_TEXT_MAX)
      }
      return undefined
    },
    (t) => {
      if (t.closing) {
        const at = stack.map((s) => s.name).lastIndexOf(t.name)
        if (at >= 0) stack.splice(at)
        return undefined
      }
      if (VOID_TAGS.has(t.name) || t.selfClose || t.rawEnd !== undefined) return undefined
      const m = byStart.get(t.start)
      stack.push({ name: t.name, el: m ? m.el : null })
      return undefined
    },
  )
  return out.map((s) => s.trim())
}

// ---------------------------------------------------------------------------------------------------------------------
// 続けて動かす（引く・キー・数字の欄）

/** 書いた結果。 */
export type AdjustWriteResult = { ok: true } | { ok: false; reason: 'others' | 'cannot' }

export interface AdjustSessionDeps {
  /** 仮の見た目（`el` null で消す）。 */
  preview(el: number | null, set?: SlidePreviewSet): void
  /** ソースへ1回書く。 */
  write(g: Grab, change: { style: Record<string, string>; attrs: Record<string, string> }): AdjustWriteResult
  /** 描き直しを待たせるか（偽にした時、今のソースで描き直す）。 */
  hold(on: boolean): void
  /** 書き終えた（読み上げ・知らせ）。 */
  done?(g: Grab, plan: AdjustPlan, result: AdjustWriteResult): void
  clock?: {
    setTimeout(fn: () => void, ms: number): unknown
    clearTimeout(id: unknown): void
  }
}

export interface AdjustSession {
  /** 今動かしている要素（無ければ null）。 */
  active(): number | null
  /** 今の行き先（無ければ null）。 */
  target(): Rect | null
  /** 始める（ほかの要素を動かしていれば、先にそれを書く）。 */
  begin(g: Grab): void
  /** 行き先を変える（仮の見た目だけ）。 */
  move(target: Rect, changed: Partial<Changed>): void
  /** 続けて押したキー: 今の行き先から変え、静かになったら書く。動かしていなければ `grab` で始める。 */
  nudge(grab: () => Grab | null, step: (r: Rect) => { rect: Rect; changed: Partial<Changed> }): boolean
  /** 書く（変えていなければ、仮の見た目を消すだけ）。 */
  commit(): void
  /** やめる（書かない）。 */
  cancel(): void
  /** 1回で書く（数字の欄・揃え）。 */
  run(g: Grab, target: Rect, changed: Partial<Changed>): void
  destroy(): void
}

const realClock = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) as unknown,
  clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
}

export function createAdjustSession(deps: AdjustSessionDeps): AdjustSession {
  const clock = deps.clock ?? realClock
  let cur: { g: Grab; target: Rect; changed: Changed; plan: AdjustPlan | null } | null = null
  let timer: unknown = null
  const stopTimer = () => {
    if (timer !== null) clock.clearTimeout(timer)
    timer = null
  }

  const finish = (write: boolean) => {
    stopTimer()
    const s = cur
    if (!s) return
    cur = null
    const plan = s.plan
    if (!write || !plan || Object.keys(plan.style).length + Object.keys(plan.attrs).length === 0) {
      deps.preview(null)
      deps.hold(false)
      return
    }
    const result = deps.write(s.g, { style: plan.style, attrs: plan.attrs })
    // 書けた時は、仮の見た目を残したまま描き直す（戻ってから進むちらつきを避ける）。
    if (!result.ok) deps.preview(null)
    deps.hold(false)
    deps.done?.(s.g, plan, result)
  }

  const begin = (g: Grab) => {
    if (cur) finish(true)
    cur = { g, target: { ...g.box }, changed: { pos: false, w: false, h: false }, plan: null }
    deps.hold(true)
  }

  const move = (target: Rect, changed: Partial<Changed>) => {
    if (!cur) return
    cur.changed = {
      pos: cur.changed.pos || changed.pos === true,
      w: cur.changed.w || changed.w === true,
      h: cur.changed.h || changed.h === true,
    }
    cur.target = target
    cur.plan = planAdjust(cur.g, target, cur.changed)
    deps.preview(cur.g.el, cur.plan.set)
  }

  return {
    active: () => cur?.g.el ?? null,
    target: () => (cur ? (cur.plan?.rect ?? cur.target) : null),
    begin,
    move,
    nudge(grab, step) {
      if (!cur) {
        const g = grab()
        if (!g) return false
        begin(g)
      }
      const s = cur as NonNullable<typeof cur>
      const next = step(s.target)
      move(next.rect, next.changed)
      stopTimer()
      timer = clock.setTimeout(() => finish(true), ADJUST_QUIET_MS)
      return true
    },
    commit: () => finish(true),
    cancel: () => finish(false),
    run(g, target, changed) {
      begin(g)
      move(target, changed)
      finish(true)
    },
    destroy() {
      // 動かしている途中で外れた時も、仮の見た目と描き直しの待ちを残さない（「もう一度」の後に描かれなくなる）。
      const was = cur !== null
      stopTimer()
      cur = null
      if (was) {
        deps.preview(null)
        deps.hold(false)
      }
    },
  }
}
