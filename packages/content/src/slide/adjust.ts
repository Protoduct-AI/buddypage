// スライドの枠の糸の、微調整（`adjust`）の受け口（SPEC_slides_ext_v03 の 4.1・5.2・6.2。TJ-2。TJ-0 の試作を書き直したもの）。
//
// - `layout`: 印（`data-bp-el`。本体が写しに振った番号）つきの要素の箱の一覧（`ElBox`）。描いた後と、`preview` の後
//   （100 ms に1回まで。最初の1回はすぐ、間の分は最後の1回にまとめる）。
// - `hit`: 押した点の一番上の要素から上へ、印つきの要素を深い方から 16 個まで。
// - `preview`: 決まった5つの性質（translate・left・top・width・height）を、その要素の `style` に CSSOM で当てる（ソースには
//   触れない。今の CSP の中。TJ-0 で違反 0）。大きさを当てる時は、書き戻し（5.2）と同じく `box-sizing: border-box` と、
//   並ぶ向きの長さなら `flex: none` も当てる（仮の見た目と、書いた後の見た目を同じにするため）。`el` が null なら全部戻す。
// - `text_start`・`text_end`: その要素だけを打てるようにして焦点を渡す。Esc か焦点が外れたら、やめて `text_end`。打った
//   文字は、文字の区間ごとの `text` で本体へ渡す（edit.ts。TG-6）。文字を直している間は `layout` を送らない（終わった後に
//   1回送る。本体は `text_end` の後に描き直す）。
//
// 枠の言う数は、本体が選ぶ・枠線を描く・動かす量の元にだけ使う（9.2 の J1）。ここは数を測って送るだけで、ソースは書かない。
// 401 個め以降の印（番号 400 以上）は、箱も `hit` も言わない（5.3）。

import { startTextSession, type TextSession } from './edit'
import {
  type ElBox,
  SLIDE_ADJUST_LIMITS,
  type SlideAdjustHostMessage,
  type SlideFrameMessage,
  type SlideTextSel,
  type SlidePreviewSet,
} from './protocol'

const MARK_ATTR = 'data-bp-el'
const MARK_VALUE = /^(?:0|[1-9][0-9]{0,6})$/
const SVG_NS = 'http://www.w3.org/2000/svg'
/** `layout` の間引き（6.2）。 */
export const LAYOUT_INTERVAL_MS = 100
const L = SLIDE_ADJUST_LIMITS

export interface AdjustDeps {
  send(msg: SlideFrameMessage): void
  nonce: string
  /** 時計（テスト用に差し替えられる）。 */
  now?: () => number
}

export interface Adjust {
  /** adjust の描きが終わった（`rendered` を送った後）。すぐ `layout` を送る。 */
  start(seq: number): void
  /** 次の描きが来た・adjust でなくなった。仮の見た目と文字の打ち込みを、知らせずにやめる（古い描きの答えは送らない）。 */
  stop(): void
  /** adjust の1通（確かめた後のもの）。今の描きの `seq` でなければ捨てる。 */
  onMessage(msg: SlideAdjustHostMessage): void
  /** 今の箱の一覧（テストと `layout` 用）。 */
  items(): ElBox[]
}

/** 印の番号（読めなければ null）。 */
export function markOf(el: Element): number | null {
  const v = el.getAttribute(MARK_ATTR)
  return v !== null && MARK_VALUE.test(v) ? Number(v) : null
}
const adjustable = (m: number | null): m is number => m !== null && m < L.els

const round1 = (n: number) => Math.round(n * 10) / 10
const round3 = (n: number) => Math.round(n * 1000) / 1000
const clamp = (n: number, min: number, max: number) => (Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0)
const coord = (n: number) => round1(clamp(n, -L.coord, L.coord))
const size = (n: number) => round1(clamp(n, 0, L.coord))

// ---- 包む箱（absolute・fixed の子の基準）を作るか ----

function cbForFixed(cs: CSSStyleDeclaration): boolean {
  const s = cs as CSSStyleDeclaration & Record<string, string | undefined>
  return (
    cs.transform !== 'none' ||
    (s.translate ?? 'none') !== 'none' ||
    (s.scale ?? 'none') !== 'none' ||
    (s.rotate ?? 'none') !== 'none' ||
    cs.filter !== 'none' ||
    (s.backdropFilter ?? 'none') !== 'none' ||
    cs.perspective !== 'none' ||
    cs.transformStyle === 'preserve-3d' ||
    /paint|layout|strict|content/.test(cs.contain) ||
    /transform|translate|scale|rotate|filter|perspective/.test(cs.willChange) ||
    (s.containerType ?? 'normal') !== 'normal' ||
    (s.contentVisibility ?? 'visible') !== 'visible'
  )
}
const cbForAbs = (cs: CSSStyleDeclaration) => cs.position !== 'static' || cbForFixed(cs)

/** 1回の測りの中の、計算した見た目の覚え（同じ要素を何度も聞かない）。 */
class StyleMemo {
  #m = new Map<Element, CSSStyleDeclaration>()
  get(el: Element): CSSStyleDeclaration {
    let cs = this.#m.get(el)
    if (!cs) {
      cs = getComputedStyle(el)
      this.#m.set(el, cs)
    }
    return cs
  }
}

/**
 * 印つきの要素ごとに、`translate` を足すと中の `position: absolute`・`fixed` の子の基準が変わる（子が飛ぶ）恐れがあるか（5.2）。
 * 子ごとに今の基準（一番近い、包む箱を作る祖先）を1回だけ探し、子と基準の間にいる祖先を全部「恐れあり」にする（間の祖先は、
 * 基準でないので、変形を足すと新しい基準になる）。箱の無い子（`display: none` の中）は数えない。
 */
function anchMap(memo: StyleMemo): Set<Element> {
  const out = new Set<Element>()
  for (const d of Array.from(document.body.getElementsByTagName('*'))) {
    if (d.namespaceURI === SVG_NS && d.localName !== 'svg') continue
    const pos = memo.get(d).position
    if (pos !== 'absolute' && pos !== 'fixed') continue
    if (d.getClientRects().length === 0) continue
    const test = pos === 'absolute' ? cbForAbs : cbForFixed
    const between: Element[] = []
    for (let p = d.parentElement; p && p !== document.body; p = p.parentElement) {
      if (test(memo.get(p))) break
      between.push(p)
    }
    for (const e of between) out.add(e)
  }
  return out
}

/** 数の並び（`scale` の計算値など）。読めなければ null。 */
const numbers = (v: string): number[] | null => {
  const parts = v.trim().split(/\s+/).map(Number)
  return parts.length > 0 && parts.every(Number.isFinite) ? parts : null
}

/**
 * 祖先の拡大（並びの 1px が、スライドの何 px に見えるか）。祖先の 2D の行列の a・d、個別の `scale`、`zoom` を掛け合わせる。
 * 祖先に回転・ゆがみ・3D・裏返し（0 か負の拡大）があれば 0（本体は動かせない。4.3）。
 */
function ancestorScale(el: Element, memo: StyleMemo): [number, number] {
  let sx = 1
  let sy = 1
  for (let p = el.parentElement; p; p = p.parentElement) {
    const cs = memo.get(p) as CSSStyleDeclaration & Record<string, string | undefined>
    const rot = cs.rotate ?? 'none'
    if (rot !== 'none' && !/^0(?:deg|rad|turn|grad)?$/.test(rot)) return [0, 0]
    const sc = cs.scale ?? 'none'
    if (sc !== 'none') {
      const n = numbers(sc)
      if (!n || n.length > 3) return [0, 0]
      const [x = 1, y = x, z = 1] = n
      if (x <= 0 || y <= 0 || z <= 0) return [0, 0]
      sx *= x
      sy *= y
    }
    if (cs.transform !== 'none') {
      let m: DOMMatrixReadOnly
      try {
        m = new DOMMatrixReadOnly(cs.transform)
      } catch {
        return [0, 0]
      }
      if (!m.is2D || Math.abs(m.b) > 1e-6 || Math.abs(m.c) > 1e-6 || m.a <= 0 || m.d <= 0) return [0, 0]
      sx *= m.a
      sy *= m.d
    }
    const zoom = Number(cs.zoom ?? '1')
    if (Number.isFinite(zoom) && zoom > 0 && zoom !== 1) {
      sx *= zoom
      sy *= zoom
    }
  }
  return [round3(clamp(sx, 0, L.scale)), round3(clamp(sy, 0, L.scale))]
}

const NUM_PX = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px$/i

/** 計算した `translate`（px 2つ。`none` は 0 0）。% や 3D など、読めなければ null。 */
export function parseTranslate(v: string | undefined): [number, number] | null {
  const t = (v ?? 'none').trim()
  if (t === 'none' || t === '') return [0, 0]
  const parts = t.split(/\s+/)
  if (parts.length > 2) return null
  const nums = parts.map((p) => NUM_PX.exec(p)?.[1])
  if (nums.some((n) => n === undefined)) return null
  const x = Number(nums[0])
  const y = nums.length === 2 ? Number(nums[1]) : 0
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > L.coord || Math.abs(y) > L.coord) return null
  return [round1(x), round1(y)]
}

const REPLACED = new Set(['img', 'svg', 'video', 'canvas', 'picture', 'object', 'embed', 'iframe'])

function displayKind(el: Element, cs: CSSStyleDeclaration): ElBox['d'] {
  const d = cs.display
  if (d === 'none') return 'none'
  if (d === 'contents') return 'inline'
  // 置き換わる要素（画像・svg）は、インラインでも変形できる箱を持つ。
  if (d === 'inline') return REPLACED.has(el.localName) ? 'block' : 'inline'
  if (d.startsWith('ruby')) return 'inline'
  if (d.startsWith('table-')) return 'cell'
  return 'block'
}

function parentFlow(el: Element, memo: StyleMemo): ElBox['pf'] {
  let p = el.parentElement
  while (p && memo.get(p).display === 'contents') p = p.parentElement
  if (!p) return 'other'
  const cs = memo.get(p)
  if (/(?:^|\s|-)flex$/.test(cs.display)) return cs.flexDirection.startsWith('column') ? 'col' : 'row'
  if (/(?:^|\s|-)grid$/.test(cs.display)) return 'grid'
  return 'other'
}

/** 計算した色を `#rrggbb`（透けていれば `#rrggbbaa`、全く透明なら null）にする。1×1 の絵に塗って読む（どの色の書き方でも sRGB の値になる）。 */
class ColorReader {
  #ctx: CanvasRenderingContext2D | null = null
  #memo = new Map<string, string | null>()
  read(css: string): string | null {
    const hit = this.#memo.get(css)
    if (hit !== undefined) return hit
    let out: string | null = null
    if (this.#ctx === null) {
      const c = document.createElement('canvas')
      c.width = 1
      c.height = 1
      this.#ctx = c.getContext('2d', { willReadFrequently: true })
    }
    const ctx = this.#ctx
    if (ctx) {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000000'
      ctx.fillStyle = css
      ctx.fillRect(0, 0, 1, 1)
      const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data
      const hex = (n: number) => n.toString(16).padStart(2, '0')
      if (a > 0) out = `#${hex(r)}${hex(g)}${hex(b)}${a === 255 ? '' : hex(a)}`
    }
    if (this.#memo.size > 500) this.#memo.clear()
    this.#memo.set(css, out)
    return out
  }
}

/**
 * 直に文字を持つか（空白だけの文字は数えない）。空の区間の印（`<!--bp:…-->`）を直に持つ要素も、打てるので数える（空の項目・
 * 空のセル。6.2 の `ElBox.txt`。TJ-9b）。
 */
const hasOwnText = (el: Element) =>
  Array.from(el.childNodes).some(
    (n) =>
      (n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '') ||
      (n.nodeType === Node.COMMENT_NODE && RUN_MARK_DATA.test((n as Comment).data) && emptyAfter(n)),
  )
const RUN_MARK_DATA = /^bp:\d{1,9}:\d{1,6}$/
/** 印の後ろに、空白でない文字の節が続かない（空の区間）。 */
const emptyAfter = (mark: Node) => {
  for (let n = mark.nextSibling; n && n.nodeType === Node.TEXT_NODE; n = n.nextSibling)
    if ((n.textContent ?? '').trim() !== '') return false
  return true
}

/** 構造を変えるキーの後、次の `text_start` を待つ間（6.2。仮: 2 秒）と、ためる字の数（仮: 100 字）。 */
export const KEY_WAIT_MS = 2000
export const KEY_WAIT_CHARS = 100

/** 当てる性質（仮の見た目）。 */
type Saved = Map<string, { value: string; priority: string }>

export function createAdjust(deps: AdjustDeps): Adjust {
  const now = deps.now ?? (() => performance.now())
  const colors = new ColorReader()
  /** 今の adjust の描き（`start` の後だけ）。 */
  let seq: number | null = null
  let lastLayout = Number.NEGATIVE_INFINITY
  let layoutTimer: ReturnType<typeof setTimeout> | null = null
  const saved = new Map<HTMLElement | SVGElement, Saved>()
  let text: {
    el: HTMLElement
    had: string | null
    minHeight: string | null
    onBlur: () => void
    session: TextSession
  } | null = null
  /** 構造を変えるキーの後にためている字（6.2。次の `text_start`・`key_none`・2 秒の、早い方で入れる）。 */
  let waiting: { chars: string; timer: ReturnType<typeof setTimeout> } | null = null
  /**
   * 木の形（`up`・`inside`・`anch`）。描きごとに、最初の `layout` の時に1回だけ求める（仮の見た目の前の値。preview のたびに
   * 求め直すと、深い入れ子で重い）。文字を打った後は、形が変わりうるので求め直す。
   */
  let tree: Map<Element, { up: number | null; inside: number[]; anch: boolean }> | null = null

  const send = (msg: SlideFrameMessage) => deps.send(msg)

  function marked(el: number): Array<HTMLElement | SVGElement> {
    const out: Array<HTMLElement | SVGElement> = []
    for (const e of Array.from(document.body.querySelectorAll(`[${MARK_ATTR}="${el}"]`)))
      if ((e instanceof HTMLElement || e instanceof SVGElement) && markOf(e) === el) out.push(e)
    return out
  }

  function buildTree(first: ReadonlyMap<number, Element>, memo: StyleMemo) {
    const anchs = anchMap(memo)
    const out = new Map<Element, { up: number | null; inside: number[]; anch: boolean }>()
    for (const e of first.values()) out.set(e, { up: null, inside: [], anch: anchs.has(e) })
    // 印つきの要素を木の順に1回だけ歩き、印つきの祖先それぞれの inside に足す（401 個で切る）。
    for (const d of Array.from(document.body.querySelectorAll(`[${MARK_ATTR}]`))) {
      const dm = markOf(d)
      if (dm === null) continue
      const self = out.get(d)
      let upFound = self === undefined
      for (let p = d.parentElement; p && p !== document.body; p = p.parentElement) {
        if (!upFound && self) {
          const pm = markOf(p)
          if (adjustable(pm)) {
            self.up = pm
            upFound = true
          }
        }
        const box = out.get(p)
        if (box && box.inside.length < L.inside) box.inside.push(dm)
      }
    }
    return out
  }

  function items(): ElBox[] {
    const memo = new StyleMemo()
    const first = new Map<number, Element>()
    const count = new Map<number, number>()
    for (const e of Array.from(document.body.querySelectorAll(`[${MARK_ATTR}]`))) {
      const m = markOf(e)
      if (!adjustable(m)) continue
      count.set(m, (count.get(m) ?? 0) + 1)
      if (!first.has(m)) first.set(m, e)
    }
    const shape = tree ?? buildTree(first, memo)
    tree = shape
    const out: ElBox[] = []
    for (const [m, e] of first) {
      const cs = memo.get(e)
      const r = e.getBoundingClientRect()
      const { up, inside, anch } = shape.get(e) ?? { up: null, inside: [], anch: false }
      const [sx, sy] = ancestorScale(e, memo)
      const html = e instanceof HTMLElement
      const z = cs.zIndex === 'auto' ? null : Number.parseInt(cs.zIndex, 10)
      let bg: string | null = null
      for (let p: Element | null = e; p; p = p.parentElement) {
        bg = colors.read(memo.get(p).backgroundColor)
        if (bg !== null) break
      }
      const pos = cs.position as ElBox['pos']
      out.push({
        el: m,
        n: count.get(m) ?? 1,
        up,
        inside,
        x: coord(r.x),
        y: coord(r.y),
        w: size(r.width),
        h: size(r.height),
        lw: size(html ? e.offsetWidth : sx > 0 ? r.width / sx : r.width),
        lh: size(html ? e.offsetHeight : sy > 0 ? r.height / sy : r.height),
        d: displayKind(e, cs),
        sx,
        sy,
        tr: parseTranslate((cs as CSSStyleDeclaration & { translate?: string }).translate),
        pos: (['static', 'relative', 'absolute', 'fixed', 'sticky'] as const).includes(pos) ? pos : 'static',
        z: z !== null && Number.isSafeInteger(z) ? z : null,
        pf: parentFlow(e, memo),
        fs: size(Number.parseFloat(cs.fontSize)),
        c: colors.read(cs.color) ?? '#00000000',
        bg,
        txt: hasOwnText(e),
        anch,
      })
    }
    return out
  }

  /** 最後に送った layout の時の、枠の大きさと、箱が全部 0×0 だったか（測り直しの合図に使う。TJ-4 の引き継ぎ）。 */
  let sentSize = ''
  let sentZero = false
  const rootSize = () => `${document.documentElement.clientWidth}x${document.documentElement.clientHeight}`

  function sendLayout() {
    if (layoutTimer !== null) clearTimeout(layoutTimer)
    layoutTimer = null
    if (seq === null) return
    // 文字を直している間は送らない（終わった時に1回送る）。
    if (text) return
    lastLayout = now()
    const list = items()
    sentSize = rootSize()
    sentZero = list.length > 0 && list.every((b) => b.w === 0 && b.h === 0 && b.x === 0 && b.y === 0)
    send({ type: 'layout', nonce: deps.nonce, seq, items: list })
  }

  /**
   * 枠の大きさが変わった・裏のタブから戻った時に、layout を送り直す（裏のタブで 0×0 の箱を送った後、次の描きまで
   * 0 のままにしない）。本体の測り直しは 8 回で止まるので、ここで拾う。
   */
  function relayout() {
    if (seq === null || text) return
    if (sentZero || rootSize() !== sentSize) scheduleLayout()
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(relayout).observe(document.documentElement)
  // Firefox は、見えない（display:none の）枠から戻った時に ResizeObserver を呼ばないことがある。窓の resize でも拾う。
  window.addEventListener('resize', relayout)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') relayout()
  })

  /** `preview` の後の `layout`（100 ms に1回まで。間の分は最後にまとめる）。 */
  function scheduleLayout() {
    const wait = lastLayout + LAYOUT_INTERVAL_MS - now()
    if (wait <= 0) {
      sendLayout()
      return
    }
    if (layoutTimer === null) layoutTimer = setTimeout(sendLayout, wait)
  }

  // ---- 仮の見た目 ----

  function restore() {
    for (const [el, props] of saved)
      for (const [k, v] of props) {
        if (v.value === '') el.style.removeProperty(k)
        else el.style.setProperty(k, v.value, v.priority)
      }
    saved.clear()
  }

  function put(el: HTMLElement | SVGElement, keep: Saved, k: string, v: string) {
    if (!keep.has(k)) keep.set(k, { value: el.style.getPropertyValue(k), priority: el.style.getPropertyPriority(k) })
    el.style.setProperty(k, v)
  }

  function preview(el: number | null, set: SlidePreviewSet | undefined) {
    restore()
    if (el !== null && set) {
      for (const e of marked(el)) {
        const keep: Saved = new Map()
        // 並び方は、当てる前に読む（当てた後は、自分の flex で変わりうる）。
        const pf = parentFlow(e, new StyleMemo())
        if (set.translate) put(e, keep, 'translate', `${set.translate[0]}px ${set.translate[1]}px`)
        if (set.left !== undefined) put(e, keep, 'left', `${set.left}px`)
        if (set.top !== undefined) put(e, keep, 'top', `${set.top}px`)
        if (set.width !== undefined) put(e, keep, 'width', `${set.width}px`)
        if (set.height !== undefined) put(e, keep, 'height', `${set.height}px`)
        if (set.width !== undefined || set.height !== undefined) {
          put(e, keep, 'box-sizing', 'border-box')
          if ((pf === 'row' && set.width !== undefined) || (pf === 'col' && set.height !== undefined))
            put(e, keep, 'flex', 'none')
        }
        saved.set(e, keep)
      }
    }
    scheduleLayout()
  }

  // ---- 文字を打つ ----

  /** `send`: 残りを送って終わる。`drop`: 送らずに終わる（崩れた）。`silent`: 知らせない（次の描き）。 */
  /** `quiet`: 文字と選びは送るが、`text_end` は送らない（次の `text_start` へ移る時。次・前のセル）。 */
  function endText(how: 'send' | 'drop' | 'silent', quiet = false) {
    const t = text
    if (!t) return
    t.session.finish(how)
    text = null
    t.el.removeEventListener('blur', t.onBlur)
    tree = null
    if (t.had === null) t.el.removeAttribute('contenteditable')
    else t.el.setAttribute('contenteditable', t.had)
    if (t.minHeight !== null) {
      if (t.minHeight === '') t.el.style.removeProperty('min-height')
      else t.el.style.setProperty('min-height', t.minHeight)
    }
    if (how === 'silent' || quiet || seq === null) return
    send({ type: 'text_end', nonce: deps.nonce, seq })
    // 間に送らなかった分も、打った文字で変わった箱も、ここで1回送る。
    sendLayout()
  }

  function caretAt(el: HTMLElement, x?: number, y?: number) {
    const sel = getSelection()
    if (!sel) return
    let range: Range | null = null
    if (x !== undefined && y !== undefined) {
      const d = document as Document & {
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
        caretRangeFromPoint?: (x: number, y: number) => Range | null
      }
      const p = d.caretPositionFromPoint?.(x, y)
      if (p && el.contains(p.offsetNode)) {
        range = document.createRange()
        range.setStart(p.offsetNode, p.offset)
      } else {
        const r = d.caretRangeFromPoint?.(x, y)
        if (r && el.contains(r.startContainer)) range = r
      }
    }
    if (range) range.collapse(true)
    else {
      // 点が無い・要素の外: 終わりに置く。
      range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
    }
    sel.removeAllRanges()
    sel.addRange(range)
  }

  function textStart(el: number, x?: number, y?: number, sel?: SlideTextSel, afterRule = false) {
    endText('send', true)
    const list = marked(el)
    const e = list[0]
    if (seq === null) return
    if (list.length !== 1 || !(e instanceof HTMLElement)) {
      // 直せない要素でも、終わりを言う（本体は描き直しを止めて待っている）。
      stopWaiting()
      send({ type: 'text_end', nonce: deps.nonce, seq })
      return
    }
    const had = e.getAttribute('contenteditable')
    e.setAttribute('contenteditable', 'plaintext-only')
    if (e.contentEditable !== 'plaintext-only') e.setAttribute('contenteditable', 'true')
    // 高さの無い要素（空の段落など）は、打つ間だけ1行の高さにする（カーソルが見えるように）。
    let minHeight: string | null = null
    if (e.getBoundingClientRect().height === 0) {
      minHeight = e.style.getPropertyValue('min-height')
      e.style.setProperty('min-height', '1lh')
    }
    const onBlur = () => endText('send')
    const session = startTextSession({
      send,
      nonce: deps.nonce,
      seq,
      el: e,
      abort: () => endText('drop'),
      keySent: startWaiting,
      afterRule,
      now,
    })
    text = { el: e, had, minHeight, onBlur, session }
    e.addEventListener('blur', onBlur)
    e.focus({ preventScroll: true })
    // 置き場: sel が点より先（6.2）。区間が見つからなければ、点か末尾。
    if (!sel || !session.place(sel)) caretAt(e, x, y)
    // 2 秒を越えて残った字は、本体の直し直し（sel つき）の時だけ入れる。押した・Enter で始めた時は捨てる（別の要素に入れない）。
    if (!sel) dropLeftover()
    // ためた字は、カーソルの位置に普通の入力として入れる。
    releaseWaiting()
  }

  /** 2 秒たっても打つ所が無かった字（次の、sel つきの text_start で入れる）。 */
  let leftover = ''
  /** leftover ができてから始まった描きの数（2 つめの描きでは、本体が直し直さないと決めたとみて捨てる）。 */
  let leftoverStarts = 0
  function dropLeftover() {
    leftover = ''
    leftoverStarts = 0
  }
  function startWaiting() {
    if (waiting) clearTimeout(waiting.timer)
    waiting = { chars: waiting?.chars ?? '', timer: setTimeout(releaseWaiting, KEY_WAIT_MS) }
  }
  function stopWaiting() {
    if (waiting) clearTimeout(waiting.timer)
    waiting = null
  }
  /** ためた字を、今の DOM（打っている要素のカーソル）に入れて、待つのをやめる（捨てない。打つ所が無い時だけ消える）。 */
  function releaseWaiting() {
    const w = waiting
    stopWaiting()
    const chars = leftover + (w?.chars ?? '')
    if (!chars) return
    // 打つ所がまだ無い（描き直しの途中で 2 秒たった）時は、次の text_start まで持っておく。
    if (text) {
      dropLeftover()
      // 途中の引き金の字で `rule` を送ったら（待ち直し）、残りはまたためる。
      const rest = text.session.insert(chars)
      if (rest && waiting) waiting.chars = (rest + waiting.chars).slice(0, KEY_WAIT_CHARS)
    } else leftover = chars.slice(0, KEY_WAIT_CHARS)
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (waiting && !e.isComposing && e.keyCode !== 229) {
        // 構造を変えるキーの後: 変換でない1字はためる。ほかの打つキーは、次の text_start まで捨てる（古い DOM を直さない）。
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey
        // 1字（サロゲートの組も1字）。Option（Mac）・AltGr（Windows は Ctrl+Alt）で打つ字もためる。
        const typing = !e.metaKey && (!e.ctrlKey || e.altKey)
        if (typing && [...e.key].length === 1) {
          e.preventDefault()
          e.stopPropagation()
          if (waiting.chars.length < KEY_WAIT_CHARS) waiting.chars += e.key
          return
        }
        if (plain && ['Enter', 'Backspace', 'Delete', 'Tab'].includes(e.key)) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
      }
      if (e.key !== 'Escape' || e.isComposing) return
      if (!text) {
        // 構造を変えるキーの後、次の text_start を待つ間の Esc: 直すのをやめる（本体は直し直さない）。
        if ((waiting || leftover) && seq !== null) {
          e.preventDefault()
          e.stopPropagation()
          stopWaiting()
          dropLeftover()
          send({ type: 'text_end', nonce: deps.nonce, seq })
        }
        return
      }
      e.preventDefault()
      e.stopPropagation()
      stopWaiting()
      endText('send')
    },
    true,
  )

  // キーを伴わずに入る字（変換の無い確定・音声入力など）も、待つ間はためる（古い DOM に入れると描き直しで消える）。
  document.addEventListener(
    'beforeinput',
    (e) => {
      if (!waiting || e.isComposing || e.inputType !== 'insertText' || !e.data) return
      e.preventDefault()
      e.stopImmediatePropagation()
      waiting.chars = (waiting.chars + e.data).slice(0, KEY_WAIT_CHARS)
    },
    true,
  )

  // ---- 押した点 ----

  function hit(id: number, x: number, y: number) {
    if (seq === null) return
    // 押した: 別の所を直す。残った字は捨てる。
    dropLeftover()
    const els: number[] = []
    for (let p: Element | null = document.elementFromPoint(x, y); p && els.length < L.hitEls; p = p.parentElement) {
      const m = markOf(p)
      if (adjustable(m) && !els.includes(m)) els.push(m)
    }
    send({ type: 'hit', nonce: deps.nonce, seq, id, els })
  }

  return {
    start(s) {
      seq = s
      if (leftover) {
        if (leftoverStarts >= 1) dropLeftover()
        else leftoverStarts += 1
      }
      tree = null
      lastLayout = Number.NEGATIVE_INFINITY
      sendLayout()
    },
    stop() {
      endText('silent')
      if (layoutTimer !== null) clearTimeout(layoutTimer)
      layoutTimer = null
      // 描き直しの前の DOM の仮の見た目（入れ替わるので戻さなくてよいが、同じ DOM のまま mode が変わる時のために戻す）。
      restore()
      seq = null
      tree = null
    },
    onMessage(msg) {
      if (seq === null || msg.seq !== seq) return
      switch (msg.type) {
        case 'hit':
          hit(msg.id, msg.x, msg.y)
          return
        case 'preview':
          preview(msg.el, msg.set)
          return
        case 'text_start':
          textStart(msg.el, msg.x, msg.y, msg.sel, msg.after_rule === true)
          return
        case 'key_none':
          releaseWaiting()
          return
      }
    },
    items,
  }
}
