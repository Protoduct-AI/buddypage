// 図とグラフの塊の描き方（T2b-12。ブラウザーだけ）。言語の名前が `mermaid`・`chart` のコードの塊を、上に絵、下に文
// （直せる欄）の形で描く。ほかのコードの塊は、今までと同じ形（決まりの toDOM のまま）。
//
// - 絵は、画面が渡す `render` が作る（`@app/editor` は、中身のオリジンも色の組も知らない）。受け取るのは `data:image/`
//   の URL だけで、`<img>` で出す（SVG を HTML として入れない。SPEC v08 の X16）。ほかの形の URL は使わない。
// - 文が変わったら、静かになってから（既定 800 ms。v07 4.1 と同じ）描き直す。前の描き直しは止める。
// - 描けないときは、理由を文字で出し、文を開いて見せる（直せる人は、そのまま直せる）。「もう一度描く」のボタン。
// - 読むだけの画面では、文は閉じておき、「文を見る」で開ける。打てる画面では、文はいつも見える。
// - 読み上げ: 絵の alt（代わりの文字）、グラフは隠した表も（画面が渡したときだけ）。状態の言葉は role=status。
import type { Node as PMNode } from '@tiptap/pm/model'
import { DOMSerializer } from '@tiptap/pm/model'
import type { EditorView, NodeView } from '@tiptap/pm/view'
import { type DiagramKind, diagramKind } from './diagram-kind'

export type DiagramResult =
  | {
      ok: true
      /** `data:image/…` の URL だけ。ほかは描かない。 */
      src: string
      width: number
      height: number
      /** 代わりの文字。 */
      alt: string
      /** グラフの表（読み上げ用に、隠して出す）。 */
      table?: { head: string[]; rows: string[][] }
      /** 絵の下に出す短い知らせ（「数でないセルを 2 つ飛ばしました」など）。 */
      note?: string
    }
  | {
      ok: false
      /** 描けなかった理由（文字としてだけ出す）。 */
      message: string
    }

export interface DiagramOptions {
  /** 絵を作る。`signal` が止まったら、答えは使わない。 */
  render(kind: DiagramKind, source: string, signal: AbortSignal): Promise<DiagramResult>
  /** 画面の言葉。 */
  labels: {
    kind(kind: DiagramKind): string
    loading: string
    showSource: string
    hideSource: string
    retry: string
    /** 文が空のとき。 */
    empty: string
  }
  /** 文が変わってから描き直すまでの時間（ms）。 */
  delayMs?: number
}

export const DIAGRAM_DELAY_MS = 800

const isDataImage = (src: string) => /^data:image\/(svg\+xml|png);/.test(src)

/** 生きている図の部品（色の組が変わったとき、全部を描き直すため）。 */
export interface DiagramRegistry {
  refresh(): void
}

export function diagramNodeViews(options: DiagramOptions): {
  nodeView: (node: PMNode, view: EditorView) => NodeView
  registry: DiagramRegistry
} {
  const live = new Set<{ refresh(): void }>()
  const nodeView = (node: PMNode, view: EditorView): NodeView => {
    const kind = diagramKind(node.attrs.language)
    if (kind === null) return plainCodeView(node)
    const v = diagramView(node, kind, options, view)
    live.add(v)
    const destroy = v.view.destroy
    v.view.destroy = () => {
      live.delete(v)
      destroy?.()
    }
    return v.view
  }
  return {
    nodeView,
    registry: {
      refresh() {
        for (const v of live) v.refresh()
      },
    },
  }
}

/** ふつうのコードの塊: 決まりの toDOM のまま（今までと同じ形）。言語が変わったら作り直す。 */
function plainCodeView(node: PMNode): NodeView {
  const spec = node.type.spec.toDOM?.(node)
  const { dom, contentDOM } = DOMSerializer.renderSpec(document, spec as never)
  return {
    dom: dom as HTMLElement,
    contentDOM: contentDOM as HTMLElement | undefined,
    update(next) {
      return next.type === node.type && next.attrs.language === node.attrs.language && sameAttrs(next, node)
    },
  }
}

const sameAttrs = (a: PMNode, b: PMNode) => {
  const keys = new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)])
  for (const k of keys) if (a.attrs[k] !== b.attrs[k]) return false
  return true
}

function diagramView(
  initial: PMNode,
  kind: DiagramKind,
  options: DiagramOptions,
  view: EditorView,
): { view: NodeView; refresh(): void } {
  const { labels } = options
  const delay = options.delayMs ?? DIAGRAM_DELAY_MS
  let node = initial

  const dom = document.createElement('div')
  dom.className = 'doc-diagram'
  dom.dataset.kind = kind
  dom.dataset.source = 'closed'
  if (typeof node.attrs.id === 'string') dom.dataset.id = node.attrs.id

  const head = document.createElement('div')
  head.className = 'doc-diagram-head'
  head.contentEditable = 'false'
  const name = document.createElement('span')
  name.className = 'doc-diagram-kind'
  name.textContent = labels.kind(kind)
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'doc-diagram-toggle'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.className = 'doc-diagram-retry'
  retry.textContent = labels.retry
  retry.hidden = true
  head.append(name, toggle, retry)

  const picture = document.createElement('div')
  picture.className = 'doc-diagram-view'
  picture.contentEditable = 'false'
  const status = document.createElement('p')
  status.className = 'doc-diagram-status'
  status.setAttribute('role', 'status')
  const img = document.createElement('img')
  img.className = 'doc-diagram-img'
  img.draggable = false
  img.decoding = 'async'
  img.hidden = true
  const note = document.createElement('p')
  note.className = 'doc-diagram-note'
  note.hidden = true
  const table = document.createElement('table')
  table.className = 'sr-only'
  table.hidden = true
  picture.append(img, status, note, table)

  const pre = document.createElement('pre')
  pre.className = 'doc-diagram-source'
  const code = document.createElement('code')
  code.className = `language-${kind}`
  pre.append(code)
  const sourceId = `doc-diagram-src-${Math.random().toString(36).slice(2, 10)}`
  pre.id = sourceId
  toggle.setAttribute('aria-controls', sourceId)

  dom.append(head, picture, pre)

  const setSource = (open: boolean) => {
    dom.dataset.source = open ? 'open' : 'closed'
    toggle.textContent = open ? labels.hideSource : labels.showSource
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  setSource(false)
  let userOpened = false
  toggle.addEventListener('click', () => {
    userOpened = dom.dataset.source !== 'open'
    setSource(userOpened)
  })

  let controller: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let shown = ''

  const fillTable = (t?: { head: string[]; rows: string[][] }) => {
    table.textContent = ''
    if (!t) {
      table.hidden = true
      return
    }
    const thead = document.createElement('thead')
    const hr = document.createElement('tr')
    for (const h of t.head) {
      const th = document.createElement('th')
      th.scope = 'col'
      th.textContent = h
      hr.append(th)
    }
    thead.append(hr)
    const tbody = document.createElement('tbody')
    for (const r of t.rows) {
      const tr = document.createElement('tr')
      r.forEach((c, i) => {
        const cell = document.createElement(i === 0 ? 'th' : 'td')
        if (i === 0) (cell as HTMLTableCellElement).scope = 'row'
        cell.textContent = c
        tr.append(cell)
      })
      tbody.append(tr)
    }
    table.append(thead, tbody)
    table.hidden = false
  }

  const draw = () => {
    timer = null
    controller?.abort()
    const source = node.textContent
    shown = source
    if (source.trim() === '') {
      dom.dataset.state = 'empty'
      img.hidden = true
      img.removeAttribute('src')
      note.hidden = true
      fillTable()
      status.textContent = labels.empty
      retry.hidden = true
      setSource(true)
      return
    }
    const mine = new AbortController()
    controller = mine
    dom.dataset.state = 'loading'
    // 前の絵は、描き終わるまで残す（打つたびにちらつかないように）。
    if (img.hidden) status.textContent = labels.loading
    retry.hidden = true
    options
      .render(kind, source, mine.signal)
      .catch((e: unknown): DiagramResult => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))
      .then((result) => {
        if (mine.signal.aborted || controller !== mine) return
        controller = null
        if (result.ok && isDataImage(result.src)) {
          dom.dataset.state = 'ready'
          img.src = result.src
          img.alt = result.alt
          img.width = Math.round(result.width)
          img.height = Math.round(result.height)
          img.hidden = false
          status.textContent = ''
          note.textContent = result.note ?? ''
          note.hidden = !result.note
          fillTable(result.table)
          if (!userOpened) setSource(false)
        } else {
          dom.dataset.state = 'error'
          img.hidden = true
          img.removeAttribute('src')
          note.hidden = true
          fillTable()
          status.textContent = result.ok ? labels.retry : result.message
          retry.hidden = false
          // 描けないときは、文を見せて直させる。
          setSource(true)
        }
      })
  }
  retry.addEventListener('click', () => draw())

  const schedule = (now: boolean) => {
    if (timer !== null) clearTimeout(timer)
    timer = now ? null : setTimeout(draw, delay)
    if (now) draw()
  }
  schedule(true)

  const nodeView: NodeView = {
    dom,
    contentDOM: code,
    update(next) {
      if (next.type !== node.type || diagramKind(next.attrs.language) !== kind) return false
      node = next
      if (typeof next.attrs.id === 'string') dom.dataset.id = next.attrs.id
      if (next.textContent !== shown) schedule(false)
      return true
    },
    // 絵と頭の部分の中の出来事（ボタンのクリックなど）は、エディターに渡さない。
    stopEvent(e) {
      const t = e.target as Node | null
      return t !== null && (head.contains(t) || picture.contains(t))
    },
    // 文（contentDOM）の外の書き換え（絵・状態の言葉）は、文書の変更ではない。
    ignoreMutation(m) {
      if (m.type === 'selection') return false
      return !code.contains(m.target)
    },
    destroy() {
      if (timer !== null) clearTimeout(timer)
      controller?.abort()
      controller = null
    },
  }
  void view
  return { view: nodeView, refresh: () => schedule(true) }
}
