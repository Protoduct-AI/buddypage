// runner（中身のオリジンの枠の中で動く。SPEC v07 4.1）。
//
// 1. 枠ごとの印を、**最初に** `#` から読んで覚える（ページのコードが `#` を変えても、印は変わらない。4.8 の P7）。
// 2. 親の窓に `ready` を1回だけ送る。直に開かれた（親がいない）・印の形が違うときは、何もしない（4.4 の8）。
// 3. 親の窓から、印の合う `render` を**1回だけ**受ける。2通目からは捨てる（同じ枠には二度と渡さない。本体の決まりと対）。
// 4. 形ごとに描いて `rendered`（高さ）を送る。高さが変わるたびに、また `rendered` を送る（本体が枠の高さを合わせるため）。
// 5. 動かした後のエラーは `error`（1通 2,000 字、100 通まで）。http・https のリンクのクリックは `open_link`
//    （枠は新しい窓を開けない。本体が確かめてから開く）。
//
// **守りは、ここに無い。** 守りは、枠の sandbox・runner のヘッダー（CSP）・本体の CSP の `frame-src`。runner は
// ページのコードと同じ所で動くので、ページのコードは runner を書き換えられる。だから、WebRTC などの入口を消す処理も
// 入れない（守りにならない。あると守れている気になる。4.8 の P2）。

import { LIMITS, NONCE_PATTERN, isPageFormat, safeLink, truncate } from '../protocol'

declare const __BP_LIBS__: { react: string; sucrase: string; mermaid: string }

interface ReactBundle {
  React: { createElement: (...args: unknown[]) => unknown }
  ReactDOM: unknown
  ReactDOMClient: {
    createRoot: (
      el: Element,
      options?: { onUncaughtError?: (e: unknown) => void; onRecoverableError?: (e: unknown) => void },
    ) => { render: (node: unknown) => void }
  }
  JsxRuntime: unknown
}
interface SucraseBundle {
  transform: (code: string, options: Record<string, unknown>) => { code: string }
}
interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void
  render: (id: string, text: string) => Promise<{ svg: string }>
}

const g = globalThis as unknown as {
  __bp_react?: ReactBundle
  __bp_sucrase?: SucraseBundle
  __bp_mermaid?: MermaidApi
}

;(() => {
  const nonce = location.hash.slice(1)
  const parentWin = window.parent
  if (parentWin === window || !NONCE_PATTERN.test(nonce)) return

  const post = (msg: Record<string, unknown>) => parentWin.postMessage({ ...msg, nonce }, '*')

  let errors = 0
  const describe = (e: unknown): string => {
    if (e instanceof Error) return e.message || e.name
    if (typeof e === 'string') return e
    try {
      return String(e)
    } catch {
      return 'error'
    }
  }
  const report = (e: unknown) => {
    if (errors >= LIMITS.errorMessages) return
    errors++
    post({ type: 'error', message: truncate(describe(e), LIMITS.errorChars) })
  }
  window.addEventListener('error', (e) => report(e.error ?? e.message ?? 'error'))
  window.addEventListener('unhandledrejection', (e) => report(e.reason))

  // リンク。window に付けるので、HTML の形が文書ごと入れ替えても残る。
  const linkTarget = (e: Event): Element | null => {
    for (const node of e.composedPath()) {
      if (!(node instanceof Element)) continue
      const name = node.localName
      if ((name === 'a' || name === 'area') && (node.hasAttribute('href') || node.hasAttribute('xlink:href')))
        return node
    }
    return null
  }
  const onLinkClick = (e: Event) => {
    const el = linkTarget(e)
    if (el === null) return
    const href = el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? ''
    let url: URL
    try {
      url = new URL(href, document.baseURI)
    } catch {
      return
    }
    const here = new URL(location.href)
    // 同じ文書の中の `#` への移動は、そのまま。
    if (url.hash !== '' && url.href.split('#')[0] === here.href.split('#')[0]) return
    e.preventDefault()
    // 中身のオリジンの中の道は、開かない（runner しか無い。移動すると、本体が枠を捨てる）。
    if (url.origin === here.origin) return
    const safe = safeLink(url.href)
    if (safe !== null) post({ type: 'open_link', url: safe })
  }
  window.addEventListener('click', onLinkClick, true)
  window.addEventListener('auxclick', onLinkClick, true)

  const loadScript = (name: keyof typeof __BP_LIBS__) =>
    new Promise<void>((resolve, reject) => {
      const s = document.createElement('script')
      s.src = __BP_LIBS__[name]
      s.onload = () => resolve()
      s.onerror = () => reject(new Error(`failed to load ${name}`))
      document.head.append(s)
    })

  // 高さ。描いた後と、大きさが変わるたび（次の描画の枠まで待って、まとめる）。
  let lastHeight = -1
  let pending = false
  const sendHeight = () => {
    pending = false
    const h = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)
    if (h === lastHeight) return
    lastHeight = h
    post({ type: 'rendered', height: h })
  }
  const scheduleHeight = () => {
    if (pending) return
    pending = true
    requestAnimationFrame(sendHeight)
  }
  const watchHeight = () => {
    lastHeight = -1
    scheduleHeight()
    const ro = new ResizeObserver(scheduleHeight)
    ro.observe(document.documentElement)
    if (document.body) ro.observe(document.body)
  }

  async function renderHtml(source: string) {
    const parsed = new DOMParser().parseFromString(source, 'text/html')
    document.documentElement.replaceWith(document.importNode(parsed.documentElement, true))
    // 取り込んだ script は動かないので、作り直して、文書の順に動かす（src のものは、読み終わるまで待つ）。
    for (const old of Array.from(document.querySelectorAll('script'))) {
      const fresh = document.createElement('script')
      for (const attr of Array.from(old.attributes)) fresh.setAttribute(attr.name, attr.value)
      fresh.textContent = old.textContent
      if (fresh.src) {
        await new Promise<void>((resolve) => {
          fresh.onload = () => resolve()
          fresh.onerror = () => resolve()
          old.replaceWith(fresh)
        })
      } else old.replaceWith(fresh)
    }
  }

  async function renderReact(source: string) {
    await Promise.all([loadScript('react'), loadScript('sucrase')])
    const react = g.__bp_react
    const sucrase = g.__bp_sucrase
    if (!react || !sucrase) throw new Error('React could not be loaded')
    const { code } = sucrase.transform(source, {
      transforms: ['jsx', 'typescript', 'imports'],
      production: true,
    })
    // 読み込めるのは、ここで渡すものだけ（SPEC v07 4.1。外の配布元から取らない）。
    const mods: Record<string, unknown> = {
      react: react.React,
      'react-dom': react.ReactDOM,
      'react-dom/client': react.ReactDOMClient,
      'react/jsx-runtime': react.JsxRuntime,
    }
    const require = (name: string) => {
      if (Object.hasOwn(mods, name)) return mods[name]
      throw new Error(`Only react and react-dom can be imported here: ${name}`)
    }
    const module = { exports: {} as Record<string, unknown> }
    new Function('require', 'module', 'exports', 'React', code)(require, module, module.exports, react.React)
    const Comp = module.exports.default
    if (typeof Comp !== 'function') throw new Error('The file has no default export (a component to draw).')
    document.body.textContent = ''
    const root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
    react.ReactDOMClient.createRoot(root, { onUncaughtError: report, onRecoverableError: report }).render(
      react.React.createElement(Comp),
    )
    await new Promise((r) => setTimeout(r, 0))
  }

  function renderSvg(source: string) {
    const parsed = new DOMParser().parseFromString(source, 'image/svg+xml')
    if (parsed.querySelector('parsererror') || parsed.documentElement.localName !== 'svg')
      throw new Error('This is not a readable SVG.')
    document.body.textContent = ''
    document.body.append(document.importNode(parsed.documentElement, true))
  }

  async function renderMermaid(source: string, image: boolean, theme: 'light' | 'dark') {
    await loadScript('mermaid')
    const mermaid = g.__bp_mermaid
    if (!mermaid) throw new Error('Mermaid could not be loaded')
    mermaid.initialize(
      image
        ? {
            // 文書の図（T2b-12）: 絵（`<img>` の SVG）として本体に返すので、文字を SVG の文字で描く（HTML の部品
            // （foreignObject）を使わない。画像の SVG では、書体と大きさが崩れやすく、書き出しで PNG に描き直すとき、
            // ブラウザーによっては絵が汚れた扱いになるため）。
            startOnLoad: false,
            securityLevel: 'strict',
            theme: theme === 'dark' ? 'dark' : 'neutral',
            htmlLabels: false,
            flowchart: { htmlLabels: false },
            fontFamily: 'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif',
          }
        : { startOnLoad: false, securityLevel: 'strict' },
    )
    const { svg } = await mermaid.render('bp-mermaid', source)
    document.body.textContent = ''
    const div = document.createElement('div')
    div.id = 'diagram'
    div.innerHTML = svg
    document.body.append(div)
    if (image) postImage(div)
  }

  /** 描いた図を、大きさの決まった SVG の文字にして返す（T2b-12）。 */
  function postImage(div: Element) {
    const el = div.querySelector('svg')
    if (!el) throw new Error('The diagram has no picture.')
    const svgEl = el as SVGSVGElement
    const box = svgEl.viewBox?.baseVal
    let width = box && box.width > 0 ? box.width : 0
    let height = box && box.height > 0 ? box.height : 0
    if (!width || !height) {
      const r = svgEl.getBoundingClientRect()
      width = r.width
      height = r.height
    }
    if (!(width >= 1) || !(height >= 1)) throw new Error('The diagram is empty.')
    // 画像として開くと、幅 100% は使えない（大きさが決まらない）。描いた大きさにする。
    svgEl.setAttribute('width', String(Math.ceil(width)))
    svgEl.setAttribute('height', String(Math.ceil(height)))
    svgEl.style.removeProperty('max-width')
    // 名前空間（xmlns）は、XMLSerializer が付ける（runner に外のホストの文字を置かない。束の見張り）。
    const svg = new XMLSerializer().serializeToString(svgEl)
    if (svg.length > LIMITS.imageChars) throw new Error('The diagram is too large to show.')
    post({ type: 'image', svg, width: Math.ceil(width), height: Math.ceil(height) })
  }

  let received = false
  window.addEventListener('message', async (e) => {
    if (received || e.source !== parentWin) return
    const d = e.data as Record<string, unknown> | null
    if (typeof d !== 'object' || d === null || d.type !== 'render' || d.nonce !== nonce) return
    const { format, source } = d
    if (!isPageFormat(format) || typeof source !== 'string') return
    received = true
    const image = d.reply === 'image'
    const theme = d.theme === 'dark' ? 'dark' : 'light'
    try {
      if (format === 'html') await renderHtml(source)
      else if (format === 'react') await renderReact(source)
      else if (format === 'svg') renderSvg(source)
      else await renderMermaid(source, image, theme)
    } catch (err) {
      report(err)
    } finally {
      // 失敗しても `rendered` は送る（枠は応答している。本体の「応答していません」の見張りは、`rendered` を待つ。P3）。
      watchHeight()
    }
  })

  post({ type: 'ready' })
})()
