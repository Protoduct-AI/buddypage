// ページの絵を描く、生きた枠1つ（TP-4。SPEC v07 4.1・4.2、3b 章の V2、4.8 の P3）。React を使わない。
//
// 流れ: 新しい枠（中身のオリジンの runner。`#` の後ろに枠ごとの印）→ runner が `ready` を1回 → 本体が、その枠に形と
// ソースを**1回だけ**渡す → runner が `rendered`・`error`・`open_link`。**同じ枠には二度と渡さない**（描き直しは、
// いつも新しい枠。画面の page-view.tsx がする）。
//
// 枠の属性: `sandbox="allow-scripts"` だけ、`allow=""`、`referrerpolicy="no-referrer"`（4.2）。本体のオリジンでは、
// ソースを HTML として扱わない（枠に文字として渡すだけ）。
//
// 枠から来る知らせは、全部「信用しないデータ」:
// - 受けるのは、**この枠の窓から**（`event.source`）、**不透明なオリジンから**（`event.origin === 'null'`）、**印の合う**
//   （`parseFrameMessage`）ものだけ。ほかの窓・捨てた枠からの知らせは、黙って捨てる（捨てた枠は、受け口ごと外す）。
// - 渡した後の `ready`（印が違っても）、印の違う `ready`、枠の2回目の読み込みは、**枠が移動した印**: 枠を捨てて `moved`。
// - 見張り（P3）: 枠を作ってから `ready` が、または渡してから `rendered` が、`timeoutMs`（既定 10 秒）来なければ、
//   枠を捨てて `unresponsive`。見張りは本体の側（枠の中のコードを信用しない）。
// - `error` は 1つの枠から 100 通まで（runner も 100 通までしか送らない）。`open_link` は、渡した後だけ。
import {
  type FrameMessage,
  LIMITS,
  type PageFormat,
  newNonce,
  parseFrameMessage,
  renderMessage,
  runnerUrl,
} from '@app/content/protocol'

/** 応答しない枠の見張りの時間（v07 4.8 の P3。仮の値）。 */
export const PAGE_FRAME_TIMEOUT_MS = 10_000

export type PageFrameFailure = 'moved' | 'unresponsive' | 'too_large'

export interface PageFrameEvents {
  /** 初めての `rendered`（描けた）。 */
  onRendered?(): void
  /** 中身の高さ（`rendered` のたび。初めての分は onRendered の後。信用しない数: 使う側で上限を置く）。 */
  onHeight?(height: number): void
  /** 動かしたときのエラー（文字。2,000 字まで）。 */
  onError?(message: string): void
  /** http・https のリンクを開きたい（確かめてから開くのは画面）。 */
  onLink?(url: string): void
  /** 枠を捨てた（移動した、応答しない、ソースが大きすぎて渡せない）。この後、知らせは来ない。 */
  onFailed?(reason: PageFrameFailure): void
}

export interface PageFrameInput {
  contentOrigin: string
  format: PageFormat
  source: string
  /** 枠を置く所。 */
  parent: HTMLElement
  /** 枠の名前（読み上げ）。 */
  title: string
  events: PageFrameEvents
  timeoutMs?: number
  /** 枠に足す class。 */
  className?: string
}

export interface PageFrame {
  readonly element: HTMLIFrameElement
  /** 捨てる（受け口を外し、見張りを止め、枠を消す）。何度呼んでもよい。 */
  dispose(): void
  readonly disposed: boolean
}

/** 枠を1つ立てて、ソースを1回だけ渡す。 */
export function mountPageFrame(input: PageFrameInput): PageFrame {
  const timeoutMs = input.timeoutMs ?? PAGE_FRAME_TIMEOUT_MS
  const nonce = newNonce()
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('allow', '')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('data-page-frame', '')
  frame.title = input.title
  if (input.className) frame.className = input.className

  let disposed = false
  let sent = false
  let rendered = false
  let loads = 0
  let errors = 0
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

  const fail = (reason: PageFrameFailure) => {
    if (disposed) return
    dispose()
    input.events.onFailed?.(reason)
  }

  const onMessage = (e: MessageEvent) => {
    if (disposed || win === null || e.source !== win || e.origin !== 'null') return
    const raw = e.data as { type?: unknown; nonce?: unknown } | null
    // 印の違う `ready` は、中身のオリジンの中で、別の印の runner へ移った印（渡す前でも同じ）。
    if (typeof raw === 'object' && raw !== null && raw.type === 'ready' && raw.nonce !== nonce) {
      fail('moved')
      return
    }
    const msg: FrameMessage | null = parseFrameMessage(e.data, nonce)
    if (msg === null) return
    switch (msg.type) {
      case 'ready': {
        if (sent) {
          fail('moved')
          return
        }
        let render: ReturnType<typeof renderMessage>
        try {
          render = renderMessage(nonce, input.format, input.source)
        } catch {
          fail('too_large')
          return
        }
        sent = true
        watch()
        // 枠は不透明なオリジンなので、宛先は '*' しか書けない。この枠の窓にだけ、この枠の `ready` を受けた後に1回。
        win.postMessage(render, '*')
        return
      }
      case 'rendered':
        if (!sent) return
        if (!rendered) {
          rendered = true
          stopTimer()
          input.events.onRendered?.()
        }
        if (!disposed) input.events.onHeight?.(msg.height)
        return
      case 'error':
        if (!sent || errors >= LIMITS.errorMessages) return
        errors++
        input.events.onError?.(msg.message)
        return
      case 'open_link':
        if (sent) input.events.onLink?.(msg.url)
        return
      default:
        // `image` は文書の図だけのもの。ページでは捨てる。
        return
    }
  }

  const onLoad = () => {
    loads++
    // 2回目の読み込みは、枠が移動した印（v07 4.1）。
    if (loads > 1) fail('moved')
  }

  window.addEventListener('message', onMessage)
  frame.addEventListener('load', onLoad)
  watch()
  frame.src = runnerUrl(input.contentOrigin, nonce)
  input.parent.append(frame)
  win = frame.contentWindow

  return {
    element: frame,
    dispose,
    get disposed() {
      return disposed
    },
  }
}
