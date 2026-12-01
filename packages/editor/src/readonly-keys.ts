// 読むだけの欄を、キーボードで選べるようにする（T2b-4。SPEC v06 の T2b-4 の (1) と R11）。
//
// 読むだけのときの欄は contenteditable ではないので、ブラウザーはカーソルを出さず、矢印や Shift+矢印で文字を
// 選べない（マウスでしか選べなかった）。コメントの役割の人がキーボードだけで、選んだ文字にコメントできるように:
// - 矢印・Home・End で、見えないカーソル（つぶれた選択）を動かす。Shift を足すと選ぶ。単語ごと（Mac は Option、
//   ほかは Ctrl）、行の端（Mac は ⌘+←→）、文書の端（Mac は ⌘+↑↓、ほかは Ctrl+Home・End）。⌘/Ctrl+A は欄の中だけを選ぶ。
// - 動かすのはブラウザーの選択（`Selection.modify`）。ProseMirror は選択の変化を読み、選んだ範囲として持つ（マウスで
//   選んだときと同じ道）。欄の外へ出る動きは、前の選択に戻す。
// - カーソルの位置は、欄の横に置いた細い棒で見せる（読むだけの欄には、ブラウザーのカーソルが出ないため）。
//
// 打てるとき（`isEditable()` が true）は何もしない。日本語の変換中も何もしない。

export interface ReadOnlyKeysTarget {
  /** 欄（ProseMirror の DOM）。 */
  dom: HTMLElement
  /** カーソルの棒を置く所（欄を包む要素。位置の基準になる）。 */
  host: HTMLElement
  isEditable(): boolean
  /**
   * ブラウザーの選択を、今すぐエディターに読ませる（ProseMirror は選択の変化を selectionchange で後から読むので、
   * 速く押すと、エディターの選択が遅れ、続けて押した「コメント」が古い範囲を使っていた）。
   */
  readSelection(): void
  /**
   * 選んだ所（動く端）が見えるように、画面を送る（ProseMirror の scrollIntoView）。読むだけの欄では、ProseMirror の
   * キーの処理が動かないので、選択を読んでも画面を送らない（レビュー1）。
   */
  revealSelection(): void
  /** DOM の位置の画面の座標（ProseMirror の coordsAtPos(posAtDOM(...))）。測れなければ null。 */
  coordsAt(node: Node, offset: number): { top: number; bottom: number; left: number } | null
}

type Alter = 'move' | 'extend'
type Direction = 'forward' | 'backward'
type Granularity = 'character' | 'word' | 'line' | 'lineboundary' | 'document'

const isMac = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** 押したキーを、動き方に読む。読まないキーは null。 */
export function readMove(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>,
  mac: boolean,
): { alter: Alter; direction: Direction; granularity: Granularity } | 'all' | null {
  const { key, shiftKey, altKey, ctrlKey, metaKey } = event
  if ((mac ? metaKey && !ctrlKey : ctrlKey && !metaKey) && !altKey && !shiftKey && key.toLowerCase() === 'a')
    return 'all'
  const alter: Alter = shiftKey ? 'extend' : 'move'
  const word = mac ? altKey && !ctrlKey && !metaKey : ctrlKey && !altKey && !metaKey
  const plain = !altKey && !ctrlKey && !metaKey
  const cmd = mac && metaKey && !altKey && !ctrlKey
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowRight': {
      const direction = key === 'ArrowRight' ? 'forward' : 'backward'
      if (plain) return { alter, direction, granularity: 'character' }
      if (word) return { alter, direction, granularity: 'word' }
      if (cmd) return { alter, direction, granularity: 'lineboundary' }
      return null
    }
    case 'ArrowUp':
    case 'ArrowDown': {
      const direction = key === 'ArrowDown' ? 'forward' : 'backward'
      if (plain) return { alter, direction, granularity: 'line' }
      if (cmd) return { alter, direction, granularity: 'document' }
      return null
    }
    case 'Home':
    case 'End': {
      const direction = key === 'End' ? 'forward' : 'backward'
      if (plain) return { alter, direction, granularity: 'lineboundary' }
      if ((mac ? metaKey : ctrlKey) && !altKey) return { alter, direction, granularity: 'document' }
      return null
    }
    default:
      return null
  }
}

/** 欄の中の、最初か最後の文字の位置。 */
function edge(dom: HTMLElement, end: boolean): { node: Node; offset: number } {
  // 4 は NodeFilter.SHOW_TEXT（名前の global が無い所でも動くように、数で書く）。
  const walker = dom.ownerDocument.createTreeWalker(dom, 4)
  let first: Text | null = null
  let last: Text | null = null
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!first) first = n as Text
    last = n as Text
  }
  if (end) return last ? { node: last, offset: last.data.length } : { node: dom, offset: dom.childNodes.length }
  return first ? { node: first, offset: 0 } : { node: dom, offset: 0 }
}

export function attachReadOnlyKeys(target: ReadOnlyKeysTarget): () => void {
  const { dom, host } = target
  const doc = dom.ownerDocument
  const win = doc.defaultView
  const caret = doc.createElement('span')
  caret.className = 'doc-ro-caret'
  caret.setAttribute('aria-hidden', 'true')
  caret.hidden = true
  host.appendChild(caret)
  // 棒は欄を包む要素を基準に置く。包む要素が位置の基準になっていなければ、基準にする（ほかの置き方は変えない）。
  const restorePosition = win && win.getComputedStyle(host).position === 'static' ? host.style.position : null
  if (restorePosition !== null) host.style.position = 'relative'

  const inside = (node: Node | null) => node !== null && dom.contains(node)

  const place = () => {
    const sel = win?.getSelection()
    const show =
      !target.isEditable() &&
      doc.activeElement === dom &&
      sel !== null &&
      sel !== undefined &&
      sel.rangeCount > 0 &&
      sel.isCollapsed &&
      inside(sel.focusNode)
    if (!show || !sel?.focusNode) {
      caret.hidden = true
      return
    }
    const at = target.coordsAt(sel.focusNode, sel.focusOffset)
    if (!at) {
      caret.hidden = true
      return
    }
    const base = host.getBoundingClientRect()
    caret.style.top = `${at.top - base.top}px`
    caret.style.left = `${at.left - base.left}px`
    caret.style.height = `${Math.max(at.bottom - at.top, 1)}px`
    caret.hidden = false
    // 動くたびに点滅を始めからにする（動いた直後は見えている）。
    caret.classList.remove('doc-ro-caret-blink')
    void caret.offsetWidth
    caret.classList.add('doc-ro-caret-blink')
  }

  const onKey = (event: KeyboardEvent) => {
    if (target.isEditable() || event.isComposing || event.defaultPrevented) return
    const move = readMove(event, isMac())
    if (!move) return
    const sel = win?.getSelection()
    if (!sel) return
    const before = snapshot(sel)
    moveSelection(sel, move)
    const moved = before !== snapshot(sel)
    // 動かすだけのキーで、もう動けない（最後の行で ↓ など）ときは、ブラウザーの既定（ページを送る）に任せる。
    // 選ぶキー（Shift つき）と全部を選ぶは、いつも止める（止めないと、ブラウザーが選択を欄の外まで広げる）。
    if (!moved && move !== 'all' && move.alter === 'move') return
    event.preventDefault()
    if (!moved) return
    target.readSelection()
    place()
    target.revealSelection()
  }

  const snapshot = (sel: Selection) =>
    sel.rangeCount === 0
      ? ''
      : `${nodeKey(sel.anchorNode)}:${sel.anchorOffset}|${nodeKey(sel.focusNode)}:${sel.focusOffset}`
  const ids = new WeakMap<Node, number>()
  let nextId = 0
  const nodeKey = (node: Node | null) => {
    if (!node) return -1
    let id = ids.get(node)
    if (id === undefined) {
      id = nextId++
      ids.set(node, id)
    }
    return id
  }

  const moveSelection = (sel: Selection, move: NonNullable<ReturnType<typeof readMove>>) => {
    if (move === 'all') {
      const a = edge(dom, false)
      const b = edge(dom, true)
      sel.setBaseAndExtent(a.node, a.offset, b.node, b.offset)
      return
    }
    // 欄の中に選択が無ければ（入ったばかり）、最初の文字の前にカーソルを置く（動かすキーは、置くだけで終わる。
    // Shift つきは、そこから選び始める）。
    if (sel.rangeCount === 0 || !inside(sel.anchorNode) || !inside(sel.focusNode)) {
      const a = edge(dom, false)
      sel.collapse(a.node, a.offset)
      if (move.alter === 'move') return
    }
    const anchor = { node: sel.anchorNode as Node, offset: sel.anchorOffset }
    const focus = { node: sel.focusNode as Node, offset: sel.focusOffset }
    if (move.granularity === 'document') {
      const to = edge(dom, move.direction === 'forward')
      if (move.alter === 'extend') sel.setBaseAndExtent(anchor.node, anchor.offset, to.node, to.offset)
      else sel.collapse(to.node, to.offset)
      return
    }
    // 選んでいる範囲を Shift なしで左右に動かすと、その端につぶす（ふつうの欄と同じ）。
    if (move.alter === 'move' && !sel.isCollapsed && move.granularity === 'character') {
      if (move.direction === 'forward') sel.collapseToEnd()
      else sel.collapseToStart()
      return
    }
    sel.modify(move.alter, move.direction, move.granularity)
    if (!inside(sel.focusNode) || !inside(sel.anchorNode)) {
      // 欄の外へ出た（最後の行の下など）。前の選択に戻す。
      sel.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset)
    }
  }

  const onSelection = () => place()
  const onFocus = () => place()
  const onBlur = () => {
    caret.hidden = true
  }
  dom.addEventListener('keydown', onKey)
  dom.addEventListener('focus', onFocus)
  dom.addEventListener('blur', onBlur)
  doc.addEventListener('selectionchange', onSelection)
  win?.addEventListener('resize', onSelection)

  return () => {
    dom.removeEventListener('keydown', onKey)
    dom.removeEventListener('focus', onFocus)
    dom.removeEventListener('blur', onBlur)
    doc.removeEventListener('selectionchange', onSelection)
    win?.removeEventListener('resize', onSelection)
    caret.remove()
    if (restorePosition !== null) host.style.position = restorePosition
  }
}
