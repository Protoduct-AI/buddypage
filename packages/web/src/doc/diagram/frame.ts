// 文書の図（Mermaid）を、中身のオリジンの枠の中で描いて、絵（SVG の文字）だけを受け取る（T2b-12。SPEC v08 の D13）。
// **本体のオリジンでは Mermaid を動かさない。** 本体は、枠に文を1回だけ渡し、返ってきた絵を `data:` の画像としてだけ使う
// （HTML として入れない。X16）。
//
// 1枚の図を描くたびに、新しい枠を作る（v07 4.1。同じ枠には二度と渡さない）。枠は見えない所に置き、絵が来たら、すぐ消す。
// 枠の決まりは、ページの枠と同じ（v07 4.2）: `sandbox="allow-scripts"` だけ、`allow=""`、`referrerpolicy="no-referrer"`。
//
// 枠から来る知らせは、全部「信用しないデータ」:
// - 受けるのは、**その枠の窓から**（`event.source`）、**不透明なオリジンから**（`event.origin === 'null'`）、印の合う
//   （`parseFrameMessage`）ものだけ。ほかは黙って捨てる。
// - `ready` は1回だけ。渡した後にもう一度来た（印が違っても）、または枠が2回読み込まれた（＝移動した）ら、枠を捨てて
//   「移動しようとした」。中身のオリジンの外へは、本体の CSP の frame-src が移らせない（v07 4.4 の4・9）。
// - 渡す前の `image`・`error`・`rendered` は捨てる。`open_link` はいつも捨てる（図の絵は画像なので、リンクは押せない）。
// - 10 秒（v07 4.8 の P3 と同じ仮の値）で絵が来なければ、枠を捨てて「時間切れ」。
// - 高さ（`rendered`）は使わない（枠は決まった大きさのまま。中身が枠を伸ばし続ける輪（TP-1 の申し送り）は起きない）。
import {
  type FrameMessage,
  type RenderTheme,
  newNonce,
  parseFrameMessage,
  renderMessage,
  runnerUrl,
} from '@app/content/protocol'

export type FrameFailure = 'timeout' | 'moved' | 'no_picture' | 'error' | 'aborted'

export type FrameImage =
  | { ok: true; svg: string; width: number; height: number }
  | { ok: false; reason: FrameFailure; message?: string }

export interface FrameRenderInput {
  contentOrigin: string
  source: string
  theme: RenderTheme
  signal?: AbortSignal
  /** 既定 10 秒。 */
  timeoutMs?: number
  /** 枠を置く所。既定は document.body。 */
  parent?: HTMLElement
}

export const FRAME_TIMEOUT_MS = 10_000
/** エラーの知らせの後、絵を待つ時間（ms）。 */
export const ERROR_GRACE_MS = 400
/** 同時に立てる枠の数（重い文書で、枠が一度に何十も立たないように）。 */
export const FRAME_CONCURRENCY = 2

let running = 0
const waiting: (() => void)[] = []

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= FRAME_CONCURRENCY) await new Promise<void>((r) => waiting.push(r))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

/** 枠を1つ立てて、図を1枚描いてもらう。 */
export function renderInFrame(input: FrameRenderInput): Promise<FrameImage> {
  if (input.signal?.aborted) return Promise.resolve({ ok: false, reason: 'aborted' })
  return slot(() => once(input))
}

function once(input: FrameRenderInput): Promise<FrameImage> {
  return new Promise<FrameImage>((resolve) => {
    if (input.signal?.aborted) {
      resolve({ ok: false, reason: 'aborted' })
      return
    }
    const nonce = newNonce()
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.setAttribute('allow', '')
    frame.setAttribute('referrerpolicy', 'no-referrer')
    frame.setAttribute('aria-hidden', 'true')
    frame.setAttribute('tabindex', '-1')
    frame.title = ''
    frame.className = 'doc-diagram-frame'
    // 見えない所に、決まった大きさで置く（描くのに大きさが要る。display:none だと、文字の大きさを測れない）。
    Object.assign(frame.style, {
      position: 'fixed',
      left: '-10000px',
      top: '0',
      width: '1200px',
      height: '900px',
      border: '0',
      opacity: '0',
      pointerEvents: 'none',
    })
    let sent = false
    let loads = 0
    let done = false
    let firstError: string | null = null
    let win: Window | null = null

    const finish = (result: FrameImage) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (grace !== null) clearTimeout(grace)
      window.removeEventListener('message', onMessage)
      input.signal?.removeEventListener('abort', onAbort)
      frame.remove()
      resolve(result)
    }
    const onAbort = () => finish({ ok: false, reason: 'aborted' })
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), input.timeoutMs ?? FRAME_TIMEOUT_MS)

    let grace: ReturnType<typeof setTimeout> | null = null
    const onMessage = (e: MessageEvent) => {
      if (done || win === null || e.source !== win || e.origin !== 'null') return
      // 印の違う `ready`（中身のオリジンの中で、別の印の runner へ移った）も、移動の印。渡す前でも同じ（この枠の
      // 本物の runner は、いつも、この印で `ready` を送る）。
      const d = e.data as { type?: unknown; nonce?: unknown } | null
      if (typeof d === 'object' && d !== null && d.type === 'ready' && d.nonce !== nonce) {
        finish({ ok: false, reason: 'moved' })
        return
      }
      const msg: FrameMessage | null = parseFrameMessage(e.data, nonce)
      if (msg === null) return
      switch (msg.type) {
        case 'ready':
          if (sent) {
            finish({ ok: false, reason: 'moved' })
            return
          }
          sent = true
          win.postMessage(
            renderMessage(nonce, 'mermaid', input.source, { reply: 'image', theme: input.theme }),
            // 枠は不透明なオリジンなので、宛先は '*' しか書けない。渡すのは、この枠の `ready` を受けた後だけ。
            '*',
          )
          return
        case 'image':
          if (sent) finish({ ok: true, svg: msg.svg, width: msg.width, height: msg.height })
          return
        case 'error':
          if (!sent || firstError !== null) return
          firstError = msg.message
          // 描けなかったときの `rendered` は、見えない枠では遅れうる（ブラウザーが、見えない別オリジンの枠の
          // requestAnimationFrame を止める）。エラーの後、少し待っても絵が来なければ、描けなかった扱い。
          grace = setTimeout(
            () => finish({ ok: false, reason: 'error', message: firstError ?? undefined }),
            ERROR_GRACE_MS,
          )
          return
        case 'rendered':
          // runner は絵を先に送り、その後で `rendered` を送る。絵の無い `rendered` は、描けなかった印。
          if (sent)
            finish(
              firstError !== null
                ? { ok: false, reason: 'error', message: firstError }
                : { ok: false, reason: 'no_picture' },
            )
          return
        default:
          return
      }
    }
    frame.addEventListener('load', () => {
      loads++
      // 2回目の読み込みは、枠が移動した印（v07 4.1）。
      if (loads > 1) finish({ ok: false, reason: 'moved' })
    })
    window.addEventListener('message', onMessage)
    input.signal?.addEventListener('abort', onAbort)
    frame.src = runnerUrl(input.contentOrigin, nonce)
    ;(input.parent ?? document.body).append(frame)
    win = frame.contentWindow
  })
}
