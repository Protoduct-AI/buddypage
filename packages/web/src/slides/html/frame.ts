// HTML のスライドを描く、生きた枠1つ（TG-5。SPEC_slides_ext_v02 の 4.1・6.2・9.2・9.4）。React を使わない。
//
// 流れ: 新しい枠（中身のオリジンの /slide.html。`#` の後ろに枠ごとの印）→ 枠の糸が `ready` を1回 → 本体が `slide` を送る。
// **同じ枠を使い回す**（描き直しのたびに `seq` を進めて送り直す。ページの枠と違う。9.2 の H2）。枠の糸の答え
// （`rendered`・`error`）は、今の `seq` のものだけを使う。
//
// 枠の属性: `sandbox="allow-scripts"` だけ、`allow=""`、`referrerpolicy="no-referrer"`（ページの枠と同じ）。本体のオリジンでは、
// ソースを HTML として扱わない（枠に文字として渡すだけ）。
//
// 枠から来る知らせは、全部「信用しないデータ」:
// - 受けるのは、**この枠の窓から**（`event.source`）、**不透明なオリジンから**（`event.origin === 'null'`）、**印の合う**
//   （`parseSlideFrameMessage`）ものだけ。ほかの窓・捨てた枠からの知らせは、黙って捨てる。
// - 2回目の `ready`（印が違っても）、枠の2回目の読み込みは、**枠が移動した印**: 枠を捨てて `moved`。
// - 見張り（9.4）: 枠を作ってから `ready` が、または送ってから `rendered`・`error` が、`timeoutMs`（既定 10 秒）来なければ、
//   枠を捨てて `unresponsive`。見張りは本体の側（枠の中のコードを信用しない）。
// - `key` は `show` の5つの名前だけ、`open_link` は `ready` の後だけ。どちらも、見せる枠（`show`）からだけ使う。
// - 画像は、本体がその文書の添付だけをバイトで渡す（images.ts）。送るときは写す（移さない。同じバイトを次の描きにも使う）。
// - `<bp-chart>` は、送る写しの中でだけ、テーマの色の SVG にする（chart.ts。TJ-3）。枠の中では描かない。
//   描いた写しが上限を越えるなら、後ろのグラフは描かずに文で見せる（fit.ts。枠を落とさない）。
// - 微調整（`adjust`。TJ-2・TG-6）: 送る直前に `annotate(seq)` で印つきの写しを作る（印の番号と、書き戻しの覚えを同じ
//   描きに揃えるため）。`layout`・`hit`・`text`・`busy`・`text_end`・`paste` と、`key` の undo・redo は、adjust の枠からだけ使う。
import {
  EDIT_KEYS,
  type ElBox,
  hitRequest,
  keyNoneMessage,
  newSlideFrame,
  pasteBody,
  parseSlideFrameMessage,
  previewMessage,
  SHOW_KEYS,
  STRUCT_KEYS,
  type SlideImage,
  type SlideMode,
  type SlidePasteRaw,
  type SlidePreviewSet,
  type SlideRemoved,
  type SlideTextSel,
  slideMessage,
  textStartMessage,
} from '@app/content/slide/protocol'
import type { Theme } from '@app/slides'
import { slideHtmlWithinLimit } from './fit'

/** 応答しない枠の見張りの時間（v02 9.4。仮の値）。 */
export const SLIDE_FRAME_TIMEOUT_MS = 10_000

export type SlideFrameFailure = 'moved' | 'unresponsive' | 'too_large'
export type ShowKey = (typeof SHOW_KEYS)[number]
export type EditKey = (typeof EDIT_KEYS)[number]
export type StructKey = (typeof STRUCT_KEYS)[number]

/** adjust の枠の文字の直し（TG-6）。`seq` はその時の描き。 */
export interface SlideTextChange {
  seq: number
  run: number
  before: string
  after: string
}

export interface SlideRendered {
  overflow: boolean
  removed: SlideRemoved
}

export interface SlideFrameEvents {
  /** 今の描きが描けた。 */
  onRendered?(result: SlideRendered): void
  /** 今の描きが描けなかった（枠の糸は DOM を空にした）。文字は 2,000 字まで。 */
  onError?(message: string): void
  /** 見せる画面のキー（next・prev・first・last・close）。 */
  onKey?(key: ShowKey): void
  /** リンクを開きたい（http・https・mailto。確かめてから開くのは画面）。 */
  onLink?(url: string): void
  /** adjust: 今の描きの箱の一覧（`seq` は描き）。 */
  onLayout?(seq: number, items: ElBox[]): void
  /** `preview` を枠へ送った（誰が送っても）。 */
  onPreview?(): void
  /** adjust: `hit` の答え（押した点の印つき要素。深い方から）。 */
  onHit?(id: number, els: number[]): void
  /** adjust: 変わった文字の区間（TG-6）。 */
  onText?(change: SlideTextChange): void
  /** adjust: 打っている間か（TG-6）。 */
  onBusy?(on: boolean): void
  /** adjust: 文字を直すのを終えた（TG-6）。 */
  onTextEnd?(seq: number): void
  /** adjust: 文字を直している間の、取り消し・やり直しのキー（TG-6）。 */
  onEditKey?(key: EditKey): void
  /** adjust: 打っている間の選び（TJ-9b。6.2 の `sel`。区間をまたぐ時は run が null）。 */
  onSel?(seq: number, run: number | null, from: number, to: number): void
  /** adjust: 構造を変えるキー・書式のキーの名前（TJ-9b。`seq` は押した時の描き）。 */
  onStructKey?(seq: number, key: StructKey): void
  /** adjust: 書式を残した貼り付け（TJ-9d。8.5 の 11）。`body` は確かめる前（本体が `validatePaste` に通す）。 */
  onPaste?(seq: number, body: SlidePasteRaw): void
  /** 枠を捨てた（移動した、応答しない、中身が大きすぎて渡せない）。この後、知らせは来ない。 */
  onFailed?(reason: SlideFrameFailure): void
}

export interface SlideFrameContent {
  /** ソース。`<bp-chart>` は送る前に、本体がテーマの色で SVG にする（TJ-3。ソースは変えない）。 */
  html: string
  /** テーマの色（`<bp-chart>` を描く色）。 */
  colors: Theme['colors']
  css: string
  vars: Record<string, string>
  images: SlideImage[]
  /**
   * adjust: 送る直前に、その描きの `seq` で印つきの写しを作る（`html` の代わりに使う。`<bp-chart>` は、この後に描く）。
   */
  annotate?: (seq: number) => string
}

export interface SlideFrameInput {
  contentOrigin: string
  /** 枠を置く所。 */
  parent: HTMLElement
  /** 枠の名前（読み上げ。「スライド n: 題」）。 */
  title: string
  mode?: SlideMode
  events: SlideFrameEvents
  timeoutMs?: number
  className?: string
}

export interface SlideFrame {
  readonly element: HTMLIFrameElement
  /** 描く（描き直す）。`ready` の前なら、最後の1つを覚えておき、`ready` で送る。 */
  render(content: SlideFrameContent): void
  /** 今の描きの番号（まだ送っていなければ -1）。 */
  readonly seq: number
  /** adjust: 押した点（スライドの座標）の要素を尋ねる。答えは `onHit`。 */
  hit(id: number, x: number, y: number): void
  /**
   * adjust: その要素の文字を直し始める（点はスライドの座標。`sel` は区間の中の置き場で、点より先。どちらも無ければ終わりに
   * カーソル）。送れたら真（直せない要素でも、枠は `text_end` を返す）。
   */
  textStart(el: number, x?: number, y?: number, sel?: SlideTextSel, afterRule?: boolean): boolean
  /** adjust: `key` を受けたが、ソースを変えなかった（TJ-9b。枠は、ためた字を今の DOM に入れて続ける）。 */
  keyNone(): void
  /**
   * adjust: 仮の見た目（TJ-4。6.2 の `preview`）。`el` が null なら、仮の見た目を全部消す。値が範囲の外なら送らずに偽。
   */
  preview(el: number | null, set?: SlidePreviewSet): boolean
  /** 捨てる（受け口を外し、見張りを止め、枠を消す）。何度呼んでもよい。 */
  dispose(): void
  readonly disposed: boolean
}

const isShowKey = (k: string): k is ShowKey => (SHOW_KEYS as readonly string[]).includes(k)
const isEditKey = (k: string): k is EditKey => (EDIT_KEYS as readonly string[]).includes(k)
const isStructKey = (k: string): k is StructKey => (STRUCT_KEYS as readonly string[]).includes(k)

/** 枠を1つ立てる。中身は `render` で何度でも渡す。 */
export function mountSlideFrame(input: SlideFrameInput): SlideFrame {
  const timeoutMs = input.timeoutMs ?? SLIDE_FRAME_TIMEOUT_MS
  const mode: SlideMode = input.mode ?? 'show'
  const { nonce, url } = newSlideFrame(input.contentOrigin)
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('allow', '')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('data-slide-frame', '')
  frame.title = input.title
  if (input.className) frame.className = input.className

  let disposed = false
  let ready = false
  let loads = 0
  let seq = -1
  /** 今の描きの答えを待っているか。 */
  let waiting = false
  let pending: SlideFrameContent | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let win: Window | null = null

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const watch = () => {
    stopTimer()
    timer = setTimeout(() => fail('unresponsive'), timeoutMs)
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    stopTimer()
    window.removeEventListener('message', onMessage)
    frame.removeEventListener('load', onLoad)
    frame.remove()
  }

  const fail = (reason: SlideFrameFailure) => {
    if (disposed) return
    dispose()
    input.events.onFailed?.(reason)
  }

  const send = (content: SlideFrameContent) => {
    if (disposed || !win) return
    let msg: ReturnType<typeof slideMessage>
    const html = slideHtmlWithinLimit(content.annotate ? content.annotate(seq + 1) : content.html, content.colors)
    try {
      msg = slideMessage(nonce, seq + 1, mode, html, content.css, content.vars, content.images)
    } catch {
      fail('too_large')
      return
    }
    seq = msg.seq
    waiting = true
    watch()
    // 枠は不透明なオリジンなので、宛先は '*' しか書けない。この枠の窓にだけ、この枠の `ready` を受けた後に送る。
    win.postMessage(msg, '*')
  }

  const onMessage = (e: MessageEvent) => {
    if (disposed || win === null || e.source !== win || e.origin !== 'null') return
    const raw = e.data as { type?: unknown; nonce?: unknown } | null
    // 印の違う `ready` は、中身のオリジンの中で、別の印の枠へ移った印。
    if (typeof raw === 'object' && raw !== null && raw.type === 'ready' && raw.nonce !== nonce) {
      fail('moved')
      return
    }
    const msg = parseSlideFrameMessage(e.data, nonce, seq < 0 ? undefined : seq)
    if (msg === null) return
    switch (msg.type) {
      case 'ready': {
        if (ready) {
          fail('moved')
          return
        }
        ready = true
        stopTimer()
        if (pending) {
          const next = pending
          pending = null
          send(next)
        }
        return
      }
      case 'rendered':
        if (!waiting || msg.seq !== seq) return
        waiting = false
        stopTimer()
        input.events.onRendered?.({ overflow: msg.overflow, removed: msg.removed })
        return
      case 'error':
        if (!waiting || msg.seq !== seq) return
        waiting = false
        stopTimer()
        input.events.onError?.(msg.message)
        return
      case 'key':
        if (ready && mode === 'show' && isShowKey(msg.key)) input.events.onKey?.(msg.key)
        if (ready && mode === 'adjust' && isEditKey(msg.key)) input.events.onEditKey?.(msg.key)
        if (ready && mode === 'adjust' && isStructKey(msg.key) && msg.seq === seq)
          input.events.onStructKey?.(msg.seq, msg.key)
        return
      case 'paste':
        if (ready && mode === 'adjust' && msg.seq === seq) input.events.onPaste?.(msg.seq, pasteBody(msg))
        return
      case 'sel':
        if (mode === 'adjust' && msg.seq === seq) input.events.onSel?.(msg.seq, msg.run, msg.from, msg.to)
        return
      case 'open_link':
        if (ready && mode === 'show') input.events.onLink?.(msg.url)
        return
      case 'layout':
        if (mode === 'adjust' && msg.seq === seq) input.events.onLayout?.(msg.seq, msg.items)
        return
      case 'hit':
        if (mode === 'adjust' && msg.seq === seq) input.events.onHit?.(msg.id, msg.els)
        return
      case 'text':
        if (mode === 'adjust' && msg.seq === seq)
          input.events.onText?.({ seq: msg.seq, run: msg.run, before: msg.before, after: msg.after })
        return
      case 'busy':
        if (mode === 'adjust' && msg.seq === seq) input.events.onBusy?.(msg.on)
        return
      case 'text_end':
        if (mode === 'adjust' && msg.seq === seq) input.events.onTextEnd?.(msg.seq)
        return
      default:
        // measured（TG-8）は、ここでは使わない。
        return
    }
  }

  const onLoad = () => {
    loads++
    // 2回目の読み込みは、枠が移動した印（v02 9.2）。
    if (loads > 1) fail('moved')
  }

  window.addEventListener('message', onMessage)
  frame.addEventListener('load', onLoad)
  watch()
  frame.src = url
  input.parent.append(frame)
  win = frame.contentWindow

  return {
    element: frame,
    render(content) {
      if (disposed) return
      if (!ready) {
        pending = content
        return
      }
      send(content)
    },
    get seq() {
      return seq
    },
    hit(id, x, y) {
      if (disposed || !win || !ready || mode !== 'adjust' || seq < 0) return
      let msg: ReturnType<typeof hitRequest>
      try {
        msg = hitRequest(nonce, seq, id, x, y)
      } catch {
        return // スライドの外の点など。
      }
      win.postMessage(msg, '*')
    },
    textStart(el, x, y, sel, afterRule) {
      if (disposed || !win || !ready || mode !== 'adjust' || seq < 0) return false
      let msg: ReturnType<typeof textStartMessage>
      try {
        msg = textStartMessage(nonce, seq, el, x, y, sel, afterRule)
      } catch {
        return false
      }
      win.postMessage(msg, '*')
      return true
    },
    keyNone() {
      if (disposed || !win || !ready || mode !== 'adjust' || seq < 0) return
      win.postMessage(keyNoneMessage(nonce, seq), '*')
    },
    preview(el, set) {
      if (disposed || !win || !ready || mode !== 'adjust' || seq < 0) return false
      let msg: ReturnType<typeof previewMessage>
      try {
        msg = previewMessage(nonce, seq, el, set)
      } catch {
        return false
      }
      input.events.onPreview?.()
      win.postMessage(msg, '*')
      return true
    },
    dispose,
    get disposed() {
      return disposed
    },
  }
}
