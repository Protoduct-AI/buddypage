// PDF の枠の糸（/pdf.html が classic の `<script src>` で読む。SPEC_files_v02 の 8.3、TD-0 (1) の報告で確定した作り）。
//
// - 枠は閉じている（`sandbox="allow-scripts"`、不透明なオリジン）。CSP は headers.ts の pdfCsp（eval なし、外へは自分の
//   /pdfjs/ だけ）。
// - pdf.js（6.5.438 の legacy）の表示の芯だけを使う: getDocument、page.render、TextLayer（字の層）。**スクリプトの仕組み
//   （PDFScriptingManager）、注釈の層、フォーム、XFA は入れない**（`enableXfa: false`、`annotationMode: DISABLE`）。
// - **Worker は、この糸が自分で blob: の classic Worker（中身は `importScripts("<中身>/lib/pdfjs-worker.<印>.js")` の1行）を
//   作り、`GlobalWorkerOptions.workerPort` で渡す。** pdf.js の既定（`workerSrc` から module の Worker）は、不透明な
//   オリジンでは作れない（Chromium は blob: の module Worker も作れない。報告の 1.2・3章）。
// - 中身のオリジンは `document.currentScript.src` から取る（`self.origin` は "null"。`location.origin` を pdf.js に見せると、
//   同じオリジンの判定が狂う。報告の 8章の 5）。
// - バイト列は本体から `open`（transfer）で1回だけ受ける。**枠は PDF を取りに行かない。** 取りに行くのは、pdf.js の付属の
//   ファイル（cMap・wasm）だけ。標準の書体は配らないので、`standardFontDataUrl` を渡さない（files.ts）。そのため pdf.js は
//   cMap・wasm を、Worker ではなくこの糸の fetch で取って Worker に渡す（`useWorkerFetch` の既定は、3つの URL が
//   そろった時だけ Worker で取る）。どちらも不透明なオリジンからの CORS の依頼で、CSP の connect-src は同じ。
// - Worker を作れない・Worker の束を読めないときは `no_worker`（本体はカードにする）。主の糸で解く逃げ道は入れない（8.3）。
// - 見えているページの前後だけ描く（IntersectionObserver、rootMargin は画面1つ分）。離れたページの canvas は捨てる。
// - 本体へ送るのは `ready`・`page`・`error`（src/pdf/protocol.ts）だけ。宛先は `open` を送ってきた本体のオリジン。

import {
  AnnotationMode,
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
  TextLayer,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import { NONCE_PATTERN } from '../protocol'
import { PDFJS_CMAP_DIR, PDFJS_WASM_DIR } from './files'
import {
  PDF_LIMITS,
  type PdfErrorReason,
  type PdfFrameGate,
  type PdfFrameMessage,
  parsePdfHostMessage,
  pdfFrameAccepts,
  pdfFrameReplyTarget,
} from './protocol'

/** Worker の束のファイルの名前（build.ts が `pdfjs-worker.<印>.js` を入れる）。 */
declare const __PDFJS_WORKER_FILE__: string

/** 1枚の canvas の画素の上限（大きな倍率と高い DPI で、メモリーを使いすぎない。pdf.js のビューアーの既定と同じ 2^25）。 */
const MAX_CANVAS_PIXELS = 2 ** 25
/** ページの間と、上下の余白（pdf.html の CSS と同じ）。 */
const GAP = 12

const script = document.currentScript as HTMLScriptElement | null
const ORIGIN = script ? new URL(script.src).origin : ''
const NONCE = location.hash.slice(1)

type PageState = {
  holder: HTMLDivElement
  task: RenderTask | null
  textLayer: TextLayer | null
  drawn: boolean
}

/** 受ける・捨てるの様子（決めは protocol.ts の pdfFrameAccepts・pdfFrameReplyTarget。単体のテストがある）。 */
const gate: PdfFrameGate = { opened: false, finished: false, replyOrigin: null }
let doc: PDFDocumentProxy | null = null
let worker: Worker | null = null
let firstWidth = 0
let firstHeight = 0
let scale = 1
let fitMode = true
let current = 0
const pages: PageState[] = []
let observer: IntersectionObserver | null = null
const root = document.getElementById('pages') as HTMLDivElement

function send(msg: PdfFrameMessage) {
  // 宛先は、最初の `open` の `event.origin`（'*' にはしない）。開く前は送らない。
  const target = pdfFrameReplyTarget(gate)
  if (target === null) return
  window.parent.postMessage(msg, target)
}

function fail(reason: PdfErrorReason) {
  if (gate.finished) return
  gate.finished = true
  send({ type: 'error', nonce: NONCE, reason })
  observer?.disconnect()
  void doc?.loadingTask.destroy()
  doc = null
  worker?.terminate()
  worker = null
  root.replaceChildren()
}

function sendPage() {
  if (doc === null || gate.finished) return
  send({ type: 'page', nonce: NONCE, page: current, scale })
}

/** 今のページ: 画面の上から 1/3 の高さにかかるページ（ページの間なら、その下のページ）。 */
function pageAtView(): number {
  if (pages.length === 0) return 0
  const y = window.scrollY + window.innerHeight / 3
  let lo = 0
  let hi = pages.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const el = pages[mid]?.holder
    if (el && el.offsetTop + el.offsetHeight + GAP / 2 <= y) lo = mid + 1
    else hi = mid
  }
  return lo + 1
}

let scrollQueued = false
function onScroll() {
  if (scrollQueued) return
  scrollQueued = true
  requestAnimationFrame(() => {
    scrollQueued = false
    const p = pageAtView()
    if (p !== current && p > 0) {
      current = p
      sendPage()
    }
  })
}

function clearPage(state: PageState) {
  state.task?.cancel()
  state.task = null
  state.textLayer?.cancel()
  state.textLayer = null
  state.drawn = false
  state.holder.replaceChildren()
  delete state.holder.dataset.state
}

async function drawPage(n: number) {
  const state = pages[n - 1]
  if (!state || state.drawn || doc === null) return
  state.drawn = true
  const myScale = scale
  let page: PDFPageProxy
  try {
    page = await doc.getPage(n)
  } catch {
    state.drawn = false
    return
  }
  // 待つ間に、倍率が変わった・離れた・閉じた。
  if (!state.drawn || myScale !== scale || gate.finished) return
  const viewport = page.getViewport({ scale })
  const width = Math.floor(viewport.width)
  const height = Math.floor(viewport.height)
  const holder = state.holder
  holder.style.width = `${width}px`
  holder.style.height = `${height}px`
  holder.style.setProperty('--scale-factor', String(scale))
  holder.style.setProperty('--user-unit', String(viewport.userUnit ?? 1))
  holder.style.setProperty('--total-scale-factor', String(scale * (viewport.userUnit ?? 1)))
  const canvas = document.createElement('canvas')
  let ratio = window.devicePixelRatio || 1
  if (viewport.width * viewport.height * ratio * ratio > MAX_CANVAS_PIXELS)
    ratio = Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height))
  canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
  canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  const text = document.createElement('div')
  text.className = 'textLayer'
  holder.replaceChildren(canvas, text)
  const task = page.render({
    canvas,
    viewport,
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
    annotationMode: AnnotationMode.DISABLE,
  })
  state.task = task
  try {
    await task.promise
  } catch {
    // 描くのを止めた（離れた・倍率が変わった）か、そのページが壊れている。ページは白いまま。
    if (state.task === task && state.drawn) holder.dataset.state = 'failed'
    return
  } finally {
    if (state.task === task) state.task = null
  }
  if (!state.drawn || myScale !== scale || gate.finished) return
  const layer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport })
  state.textLayer = layer
  try {
    await layer.render()
  } catch {
    // 字の層が作れなくても、絵は出ている。
  }
  // 描き終わり（絵と字の層）。ブラウザーのテストは、これを待ってから画素と字を数える（WebKit は描く前の canvas を読むと
  // 0 を返すことがある。TD-0）。本体には送らない（ページの中だけの印）。
  if (state.textLayer === layer && state.drawn && myScale === scale) holder.dataset.state = 'drawn'
}

/** 全部のページの置き場の大きさを、今の倍率で決め直す（描いた絵は捨てる）。 */
function layout() {
  observer?.disconnect()
  const w = `${Math.floor(firstWidth * scale)}px`
  const h = `${Math.floor(firstHeight * scale)}px`
  for (const state of pages) {
    clearPage(state)
    state.holder.style.width = w
    state.holder.style.height = h
  }
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const n = Number((e.target as HTMLElement).dataset.page)
        const state = pages[n - 1]
        if (!state) continue
        if (e.isIntersecting) void drawPage(n)
        else if (state.drawn) clearPage(state)
      }
    },
    // 見えているページと、その上下の画面1つ分だけ描く。
    { root: null, rootMargin: '100% 0px' },
  )
  for (const state of pages) observer.observe(state.holder)
}

function scrollToPage(n: number) {
  const el = pages[n - 1]?.holder
  if (el) window.scrollTo(0, Math.max(0, el.offsetTop - GAP))
}

function fitScale(): number {
  const width = document.documentElement.clientWidth - GAP * 2
  if (firstWidth <= 0 || width <= 0) return 1
  return Math.min(Math.max(width / firstWidth, PDF_LIMITS.minScale), PDF_LIMITS.maxScale)
}

function setScale(next: number) {
  const keep = current || 1
  scale = next
  layout()
  scrollToPage(keep)
  current = keep
}

function makeWorker(): Worker {
  const url = `${ORIGIN}/lib/${__PDFJS_WORKER_FILE__}`
  const src = URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(url)});`], { type: 'text/javascript' }))
  const w = new Worker(src)
  // 読み込みが終われば blob: の URL は要らない（すぐ外すと、読み込む前に消すブラウザーがある）。
  setTimeout(() => URL.revokeObjectURL(src), 60_000)
  return w
}

async function open(data: ArrayBuffer) {
  try {
    worker = makeWorker()
  } catch {
    // 枠の中で Worker を作れない（古いブラウザー、CSP の worker-src）。
    fail('no_worker')
    return
  }
  // Worker の束が読み込めない（束が無い・CSP で止まった）と、pdf.js は待ち続ける。開く前の失敗は no_worker として返す。
  worker.addEventListener('error', () => {
    if (doc === null) fail('no_worker')
  })
  GlobalWorkerOptions.workerPort = worker
  let loaded: PDFDocumentProxy
  try {
    loaded = await getDocument({
      data: new Uint8Array(data),
      cMapUrl: `${ORIGIN}${PDFJS_CMAP_DIR}`,
      cMapPacked: true,
      wasmUrl: `${ORIGIN}${PDFJS_WASM_DIR}`,
      enableXfa: false,
      stopAtErrors: false,
    }).promise
  } catch (err) {
    fail((err as { name?: unknown } | null)?.name === 'PasswordException' ? 'password' : 'broken')
    return
  }
  if (gate.finished) {
    void loaded.loadingTask.destroy()
    return
  }
  if (loaded.numPages > PDF_LIMITS.maxPages || loaded.numPages < 1) {
    doc = loaded
    fail(loaded.numPages < 1 ? 'broken' : 'too_many_pages')
    return
  }
  doc = loaded
  let first: PDFPageProxy
  try {
    first = await loaded.getPage(1)
  } catch {
    fail('broken')
    return
  }
  const vp = first.getViewport({ scale: 1 })
  firstWidth = vp.width
  firstHeight = vp.height
  const holders: HTMLDivElement[] = []
  for (let i = 1; i <= loaded.numPages; i++) {
    const holder = document.createElement('div')
    holder.className = 'page'
    holder.dataset.page = String(i)
    holders.push(holder)
    pages.push({ holder, task: null, textLayer: null, drawn: false })
  }
  root.replaceChildren(...holders)
  scale = fitScale()
  current = 1
  layout()
  send({ type: 'ready', nonce: NONCE, pages: loaded.numPages })
  sendPage()
  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', () => {
    if (fitMode && doc !== null && !gate.finished) {
      const next = fitScale()
      if (Math.abs(next - scale) > 1e-3) {
        setScale(next)
        sendPage()
      }
    }
  })
}

window.addEventListener('message', (e) => {
  if (!NONCE_PATTERN.test(NONCE) || ORIGIN === '') return
  const msg = parsePdfHostMessage(e.data, NONCE)
  if (msg === null) return
  // 送り手は window.parent だけ。`open` は1つの枠に1回だけ、http(s) のオリジンからだけ。ほかの命令は、開いた後に同じ本体からだけ。
  const accept = pdfFrameAccepts(gate, { fromParent: e.source === window.parent, origin: e.origin }, msg.type)
  if (accept === null) return
  if (msg.type === 'open') {
    gate.opened = true
    // これが返す知らせの宛先になる（最初の `open` の e.origin。pdfFrameReplyTarget）。
    gate.replyOrigin = e.origin
    void open(msg.data)
    return
  }
  if (doc === null) return
  switch (msg.type) {
    case 'goto': {
      const n = Math.min(msg.page, pages.length)
      scrollToPage(n)
      current = n
      break
    }
    case 'zoom':
      fitMode = false
      setScale(msg.scale)
      break
    case 'fit':
      fitMode = true
      setScale(fitScale())
      break
  }
  // 命令を受けたら、いつも今のページを返す（本体の見張りが、枠が生きていることを知る）。
  sendPage()
})
