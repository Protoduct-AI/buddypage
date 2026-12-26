// スライドの枠の糸（/slide.html の中で動く、当方の束。SPEC_slides_ext_v02 の 8.3。TG-4 は `show` だけ）。
//
// 1. 印（`#` の後ろ）を読み、`ready` を1回。
// 2. `slide` を受けるたびに: ソースを `DOMParser` で読む → 外すもの（5.4）を外し、数える → 画像の `attachment:<ID>` を
//    `blob:` に差し替える（渡されていない ID は灰色の箱）→ テーマの変数・既定の `body` の CSS・共通の CSS・動きを止める CSS を
//    置く（書体の `@font-face` は、始めに1回置く）→ `<body>` の中身を入れ替える → 書体と画像を読み終えてから `rendered`。
//    - **`requestAnimationFrame` を待ちに使わない**（画面の外の別オリジンの枠では、Chromium が回さない。v02 の D5）。
//      `setTimeout` も置かない（隠れた窓で間引かれる）。待つのは約束（Promise）だけ。配置は、読んで強制する。
//    - **描きに失敗したら、DOM を空にして `error`（`seq` つき）**（v02 の E）。前の1枚の絵を残さない。
// 3. `show`: リンク（http・https・mailto）を `open_link`、決まったキーを名前（next・prev・first・last・close）で知らせる。
//    `edit`（TG-6）・`measure`（TG-8）は、描くところまで同じ。その先の受け口は、その作業で足す。
//    `adjust`（SPEC_slides_ext_v03 の 4.1・6.2。TJ-2）: `edit` と同じく描き、`rendered` の後に `layout`。`hit`・`preview`・
//    `text_start` を受ける（adjust.ts）。adjust でない描き・古い `seq` への adjust の1通は捨てる。
//
// 守りは CSP と sandbox（スクリプトは当方の束だけ。ソースの中のスクリプトは、ブラウザーが止める）。ここで外すのは、
// 見た目を安定させるため（と、CSP で止まらない meta refresh のため。9.2 の H13）。
// **本体から来るものも、信用しない**: 送り手が親の窓か、本体のオリジンか、印・形・大きさを確かめる（protocol.ts）。

import { createAdjust } from './adjust'
import {
  NONCE_PATTERN,
  parseSlideHostMessage,
  SLIDE_FONT_VARS,
  SLIDE_HEIGHT,
  SLIDE_LIMITS,
  SLIDE_VAR_RULES,
  SLIDE_WIDTH,
  type SlideFrameMessage,
  type SlideMessage,
  type SlideRemoved,
  safeSlideLink,
} from './protocol'

/** `@font-face` の CSS（build.ts が、本体の fonts.css から作って入れる。URL は中身のオリジンの /fonts/…）。 */
declare const __BP_FONT_CSS__: string

const NONCE = location.hash.slice(1)
const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'

/** 外す要素（5.4）。数え方: script はスクリプト、外から読むものは external、ほか（フォーム・meta など）は数えない。 */
const REMOVE_SCRIPT = new Set(['script'])
const REMOVE_EXTERNAL = new Set([
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'portal',
  'video',
  'audio',
  'source',
  'track',
  'link',
])
const REMOVE_QUIET = new Set([
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'option',
  'optgroup',
  'datalist',
  'meta',
  'base',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'param',
])

/** URL を持つ属性（外の読み込み・スクリプトになりうるもの）。 */
const URL_ATTRS = new Set([
  'src',
  'srcset',
  'href',
  'xlink:href',
  'background',
  'poster',
  'lowsrc',
  'dynsrc',
  'action',
  'formaction',
  'data',
  'codebase',
  'ping',
  'longdesc',
  'imagesrcset',
])

/** 渡されていない添付の代わり（灰色の箱）。 */
const MISSING_IMAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180" preserveAspectRatio="none"><rect width="320" height="180" fill="#cccccc"/></svg>',
)}`

const ATTACHMENT_REF = /^attachment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/
const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+[;,]/i

/**
 * `javascript:` の URL か。ブラウザーと同じく、頭の制御文字・空白を飛ばし、中のタブ・改行を無視して見る
 * （`" java\tscript:…"` も `javascript:`）。
 */
function isJavascriptUrl(value: string): boolean {
  let s = ''
  for (const ch of value) {
    const c = ch.charCodeAt(0)
    if (s === '' && c <= 0x20) continue
    if (c === 0x09 || c === 0x0a || c === 0x0d) continue
    s += ch
    if (s.length >= 11) break
  }
  return s.toLowerCase() === 'javascript:'
}

/**
 * 当方の決まった CSS（データから作らない文字）。変数の既定は `@app/slides` の既定のテーマと同じ値。本体が渡した変数は、
 * 確かめてから `:root` に CSSOM で置く（この既定に勝つ）。`bp-chart` は塊（SPEC_slides_ext_v03 0b・7.3。無いとインラインになり、
 * 選ぶ箱と置き方が崩れる。中身は本体が描いた SVG）。
 */
const BASE_CSS = `:root{--bp-bg:#ffffff;--bp-text:#0d0d0d;--bp-muted:#666666;--bp-accent:#0d0d0d;--bp-on-accent:#ffffff;--bp-font-sans:${SLIDE_FONT_VARS['--bp-font-sans']};--bp-font-mono:${SLIDE_FONT_VARS['--bp-font-mono']};--bp-heading-font:var(--bp-font-sans);--bp-heading-weight:700;--bp-space:64px;--bp-radius:24px}
html,body{margin:0;padding:0;width:${SLIDE_WIDTH}px;height:${SLIDE_HEIGHT}px;overflow:hidden}
body{position:relative;background:var(--bp-bg);color:var(--bp-text);font-family:var(--bp-font-sans)}
bp-chart{display:block}`

/**
 * 動きを止める（5.4・9.2 の H8）。層（`@layer`）に入れて、最初に宣言する: `!important` どうしでは、先に宣言した層が、
 * 後の層と層に入っていない規則に勝つ（ソースの `<style>` の `!important` に負けない）。`style` 属性の分は、外す時に消す。
 */
const NO_MOTION_CSS = `@layer bp-no-motion{*,*::before,*::after,::backdrop,::marker{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`

let replyOrigin: string | null = null
let current: { seq: number; mode: SlideMessage['mode'] } | null = null
/** 描きの番号（受けた順。新しい描きが来たら、古い描きの続きは何も送らない）。 */
let renderId = 0
let blobUrls: string[] = []

function send(msg: SlideFrameMessage) {
  if (replyOrigin === null) return
  window.parent.postMessage(msg, replyOrigin)
}

const adjust = createAdjust({ send, nonce: NONCE })

// ---- 外す・差し替える（5.4）----

function rewriteCss(css: string, images: ReadonlyMap<string, string>, removed: SlideRemoved): string {
  let out = css.replace(/@import\b[^;]*;?/gi, () => {
    removed.external++
    return ''
  })
  out = out.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_all, _q, raw: string) => {
    const u = raw.trim()
    const m = ATTACHMENT_REF.exec(u)
    if (m) {
      const blob = images.get(m[1] ?? '')
      if (blob) return `url("${blob}")`
      removed.missing++
      return `url("${MISSING_IMAGE}")`
    }
    if (DATA_IMAGE.test(u) && !/["\\]/.test(u)) return `url("${u}")`
    // 当方の書体の道でもなく、画像でもないもの（外の URL・相対の道）。どのみち CSP が止める。
    removed.external++
    return 'none'
  })
  return out
}

function removeMotion(el: Element) {
  const style = (el as HTMLElement).style as CSSStyleDeclaration | undefined
  if (!style) return
  for (const name of Array.from(style)) if (/^(?:animation|transition)/.test(name)) style.removeProperty(name)
}

/** 1つの URL の属性を確かめる。残すなら新しい値、外すなら null。 */
function checkUrlAttr(
  el: Element,
  name: string,
  value: string,
  images: ReadonlyMap<string, string>,
  removed: SlideRemoved,
): string | null {
  const v = value.trim()
  if (isJavascriptUrl(value)) {
    removed.scripts++
    return null
  }
  const tag = el.localName
  const svg = el.namespaceURI === SVG_NS
  if (name === 'href' || name === 'xlink:href') {
    // リンク（HTML の <a>・<area>、SVG の <a>）: 開いてよい外のリンクと、頁の中の # だけ残す（押した時は枠の糸が受ける）。
    if (tag === 'a' || tag === 'area') return safeSlideLink(v) !== null || v.startsWith('#') ? v : null
    if (svg) {
      // SVG の <use>・<image>・<feImage> など: 中の # と、画像（添付・data:）だけ。
      if (v.startsWith('#')) return v
      if (tag === 'image' || tag === 'feImage') return imageUrl(v, images, removed)
      removed.external++
      return null
    }
    // ほかの HTML の href（<link> は外した後）。読み込みにはならないが、残す理由も無い。
    return null
  }
  if (name === 'src' && tag === 'img') return imageUrl(v, images, removed)
  // srcset・poster・background・ping・action など: 外の読み込み・送り先になりうるので、全部外す。
  if (v !== '') removed.external++
  return null
}

/** 画像の URL（添付は blob:、data: の画像はそのまま、ほかは外す）。 */
function imageUrl(v: string, images: ReadonlyMap<string, string>, removed: SlideRemoved): string | null {
  const m = ATTACHMENT_REF.exec(v)
  if (m) {
    const blob = images.get(m[1] ?? '')
    if (blob) return blob
    removed.missing++
    return MISSING_IMAGE
  }
  if (DATA_IMAGE.test(v)) return v
  if (v !== '') removed.external++
  return null
}

function sanitize(doc: Document, images: ReadonlyMap<string, string>): SlideRemoved {
  const removed: SlideRemoved = { scripts: 0, external: 0, missing: 0 }
  // 要素を外す（中身ごと）。名前空間によらず、名前で見る（SVG の <script> も）。
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (!el.isConnected) continue
    const tag = el.localName.toLowerCase()
    if (REMOVE_SCRIPT.has(tag)) removed.scripts++
    else if (REMOVE_EXTERNAL.has(tag)) removed.external++
    else if (!REMOVE_QUIET.has(tag)) continue
    el.remove()
  }
  // 属性を外す・差し替える。
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')) {
        removed.scripts++
        el.removeAttributeNode(attr)
        continue
      }
      if (name === 'loading' || name === 'target' || name === 'download' || name === 'srcdoc') {
        // 画面の外の枠でも画像を読む（遅れて読むと、待ちが終わらない）。新しい窓・保存・中の文書は作らない。
        el.removeAttributeNode(attr)
        continue
      }
      if (name === 'style') {
        el.setAttribute('style', rewriteCss(attr.value, images, removed))
        removeMotion(el)
        continue
      }
      const isUrl = URL_ATTRS.has(name) || (attr.namespaceURI === XLINK_NS && attr.localName === 'href')
      if (isUrl) {
        const next = checkUrlAttr(el, attr.namespaceURI === XLINK_NS ? 'xlink:href' : name, attr.value, images, removed)
        if (next === null) el.removeAttributeNode(attr)
        else if (next !== attr.value) attr.value = next
        continue
      }
      // SVG の動き（<set to="javascript:…">）などの、ほかの属性の javascript:。
      if (isJavascriptUrl(attr.value)) {
        removed.scripts++
        el.removeAttributeNode(attr)
      }
    }
  }
  for (const st of Array.from(doc.getElementsByTagName('style')))
    st.textContent = rewriteCss(st.textContent ?? '', images, removed)
  return removed
}

// ---- 描く ----

const headStyles: HTMLStyleElement[] = []

function style(text: string): HTMLStyleElement {
  const el = document.createElement('style')
  el.textContent = text
  return el
}

/** 描いた物を全部消す（失敗した時。前の1枚の絵を残さない）。 */
function clear() {
  document.body?.replaceChildren()
  for (const el of headStyles.splice(0)) el.remove()
  for (const name of Object.keys(SLIDE_VAR_RULES)) document.documentElement.style.removeProperty(name)
  for (const u of blobUrls.splice(0)) URL.revokeObjectURL(u)
}

/** 画像の要素が読み終わる（読めなくてもよい）まで。 */
function imageLoaded(img: HTMLImageElement): Promise<void> {
  if (img.complete) return Promise.resolve()
  return new Promise((resolve) => {
    img.addEventListener('load', () => resolve(), { once: true })
    img.addEventListener('error', () => resolve(), { once: true })
  })
}

/** CSS の背景に使った blob: も、先に読んでおく（`decode` を待つ。読めなくてもよい）。 */
function preload(url: string): Promise<void> {
  const img = new Image()
  img.src = url
  return img.decode().then(
    () => undefined,
    () => undefined,
  )
}

/** はみ出し（5.4: 1280 × 720 の外に、見えている箱がある）。重い DOM で固まらないよう、見る数に上限を置く。 */
function overflowing(): boolean {
  const body = document.body
  if (body.scrollWidth > SLIDE_WIDTH || body.scrollHeight > SLIDE_HEIGHT) return true
  const all = body.getElementsByTagName('*')
  const n = Math.min(all.length, 5000)
  for (let i = 0; i < n; i++) {
    const r = (all[i] as Element).getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && (r.right > SLIDE_WIDTH + 1 || r.bottom > SLIDE_HEIGHT + 1)) return true
  }
  return false
}

async function render(msg: SlideMessage, id: number) {
  // 画像を blob: にする（この描きの分。古い描きの分は、入れ替えた後に放す）。
  const urls: string[] = []
  const images = new Map<string, string>()
  for (const im of msg.images) {
    const u = URL.createObjectURL(new Blob([im.bytes], { type: im.type }))
    urls.push(u)
    images.set(im.id, u)
  }
  let committed = false
  try {
    const doc = new DOMParser().parseFromString(msg.html, 'text/html')
    const removed = sanitize(doc, images)
    // <frameset> だけのソースなどで <body> が無い（外した後）。描けない（v02 の E）。
    if (doc.body?.localName !== 'body') throw new Error('The slide has no body.')
    const deckCss = rewriteCss(msg.css, images, removed)

    // 置く: テーマの変数（確かめた値だけ。CSSOM で）、既定の CSS、共通の CSS。ソースの <head> の <style> も使う。
    const root = document.documentElement.style
    for (const name of Object.keys(SLIDE_VAR_RULES)) root.removeProperty(name)
    for (const [name, value] of Object.entries(msg.vars)) {
      const rule = Object.hasOwn(SLIDE_VAR_RULES, name) ? SLIDE_VAR_RULES[name] : undefined
      if (rule?.test(value)) root.setProperty(name, value)
    }
    for (const el of headStyles.splice(0)) el.remove()
    headStyles.push(style(deckCss))
    for (const st of Array.from(doc.head?.getElementsByTagName('style') ?? []))
      headStyles.push(document.importNode(st, true))
    document.head.append(...headStyles)

    const frag = document.createDocumentFragment()
    for (const n of Array.from(doc.body.childNodes)) frag.append(document.importNode(n, true))
    document.body.replaceChildren(frag)
    committed = true
    const old = blobUrls
    blobUrls = urls
    for (const u of old) URL.revokeObjectURL(u)
    current = { seq: msg.seq, mode: msg.mode }

    // 待つ: 配置を読んで強制し（書体の読み込みが始まる）、書体と画像を待つ。rAF も時計も使わない（v02 の D5）。
    void document.body.offsetHeight
    await Promise.all([
      document.fonts.ready,
      ...Array.from(document.images, imageLoaded),
      ...[...images.values()].map(preload),
    ])
    if (id !== renderId) return
    void document.body.offsetHeight
    await document.fonts.ready
    if (id !== renderId) return
    send({ type: 'rendered', nonce: NONCE, seq: msg.seq, overflow: overflowing(), removed })
    if (msg.mode === 'adjust') adjust.start(msg.seq)
  } catch (err) {
    if (!committed) for (const u of urls) URL.revokeObjectURL(u)
    if (id !== renderId) return
    fail(msg, err)
  }
}

function fail(msg: Pick<SlideMessage, 'seq' | 'mode'>, err: unknown) {
  clear()
  current = { seq: msg.seq, mode: msg.mode }
  const text = err instanceof Error ? err.message : 'The slide could not be drawn.'
  send({ type: 'error', nonce: NONCE, seq: msg.seq, message: text.slice(0, SLIDE_LIMITS.errorChars) })
}

// ---- show: リンクとキー ----

/** 押された所の、いちばん近いリンク（HTML の <a>・<area>、SVG の <a>）。 */
function linkOf(target: EventTarget | null): Element | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return el?.closest('a, area') ?? null
}

function linkHref(a: Element): string | null {
  return a.getAttribute('href') ?? a.getAttributeNS(XLINK_NS, 'href')
}

document.addEventListener(
  'click',
  (e) => {
    const a = linkOf(e.target)
    if (!a) return
    // 枠の中では、どのリンクでも移らない（移ると2回目の読み込みになる）。開くのは本体（行き先のホスト名を見せて確かめる。H5）。
    e.preventDefault()
    if (current?.mode !== 'show') return
    const url = safeSlideLink(linkHref(a) ?? '')
    if (url !== null) send({ type: 'open_link', nonce: NONCE, url })
  },
  true,
)

/** 見せる画面のキー（本体の presenter.tsx と同じ組）。押されたキーそのものは送らない。 */
function showKey(e: KeyboardEvent): 'next' | 'prev' | 'first' | 'last' | 'close' | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null
  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
      return 'next'
    case ' ':
      return e.shiftKey ? 'prev' : 'next'
    case 'Enter':
      // リンクの上の Enter は、リンクを押したことにする（click で open_link）。
      return linkOf(e.target) ? null : 'next'
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'PageUp':
    case 'Backspace':
      return 'prev'
    case 'Home':
      return 'first'
    case 'End':
      return 'last'
    case 'Escape':
      return 'close'
    default:
      return null
  }
}

document.addEventListener(
  'keydown',
  (e) => {
    if (current?.mode !== 'show') return
    const key = showKey(e)
    if (key === null) return
    e.preventDefault()
    send({ type: 'key', nonce: NONCE, key })
  },
  true,
)

// ---- 受け口 ----

function start() {
  if (window.parent === window || !NONCE_PATTERN.test(NONCE)) return
  document.head.append(style(__BP_FONT_CSS__), style(NO_MOTION_CSS), style(BASE_CSS))
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return
    // 本体は、宛先にできるオリジン（http・https）。最初の `slide` の送り手のオリジンに決め、ほかからは受けない。
    if (e.origin === 'null' || !/^https?:\/\/[^/]+$/.test(e.origin)) return
    if (replyOrigin !== null && e.origin !== replyOrigin) return
    const msg = parseSlideHostMessage(e.data, NONCE)
    if (msg === null) return
    if (msg.type !== 'slide') {
      // adjust の1通は、描いた後の adjust の時だけ（今の `seq` かは adjust.ts が見る）。
      if (replyOrigin !== null && current?.mode === 'adjust') adjust.onMessage(msg)
      return
    }
    replyOrigin ??= e.origin
    adjust.stop()
    const id = ++renderId
    void render(msg, id)
  })
  window.parent.postMessage({ type: 'ready', nonce: NONCE } satisfies SlideFrameMessage, '*')
}

start()
