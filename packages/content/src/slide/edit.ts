// スライドの枠の糸の、文字を直す1回分（TG-6。SPEC_slides_ext_v02 の 4.3 の 3〜5・8、v03 の 6.2）。adjust.ts の
// `text_start` で始まり、`text_end` で終わる（Esc・焦点が外れた・節の並びが崩れた）。
//
// - 打ち始めに、その要素の中の、文字の区間ごとの文字の節を覚える（区間の印 `<!--bp:<seq>:<番号>-->` の次の文字の節）。
//   印の無い文字の節（空白だけの区間など）と、要素・コメントの並び（「骨組み」）も覚える。
// - 打てるのは文字の出し入れだけ。`beforeinput` で決まった種類だけを受け、エンジンには打たせず、範囲の両端が同じ1つの
//   区間の中にある時だけ、その区間の文字の節を自分で書き換える（節は割らない。エンジンにより、区間の文字を全部消すと印の
//   コメントまで消すため。Chromium の plaintext-only は消す範囲を言わないので、字・単語の切れ目を Intl.Segmenter で求め、
//   区間の端で止める）。取り消し・やり直しは、枠の中では行わず、本体へ `key` で知らせる。
// - 変換（日本語入力）の途中だけはエンジンに任せる（断れない）。確定の後に骨組みを確かめる。
// - 貼り付けは、素の文字だけにして、同じ区間の中に入れる（改行は空白に）。落とし込みは断る。
// - 打った後に骨組みが打ち始めと違えば（変換の途中など）、その分は送らず、直しを終える（本体は `text_end` で描き直す）。
//   エンジンが空の要素に足す `<br>` だけは数えない（ソースには文字しか戻さない）。
// - 変わった区間ごとに `text`（seq・番号・前の文字・後の文字）。「前の文字」は、その区間で最後に送った文字。打鍵は 300 ms で
//   まとめ、変換中は送らない。焦点が外れた時と Esc はすぐ送る（`finish`）。
// - `busy`: 打ち始めと変換の始まりで on、送る物が無くなって変換も終わった時と、直しを終えた時に off。
// - 見た目の空白を保つために入れたノーブレークスペース（端と、空白の隣）は、打って変わった所だけ、ふつうの空白として送る
//   （前からあったものは、そのまま）。
// - 選び（`sel`。TJ-9b。v03 の 6.2）: 選びが変わった時に、区間の番号と、その中の位置を送る（100 ms に1回まで）。1つの区間の
//   中でなければ run は null。`key` と `text_end` の前には、たまった `text` を先に送り、次に今の `sel` を必ず送る。
// - キーの名前（TJ-9b）: Enter・Shift+Enter・端の Backspace・Delete・（項目・セルの中の）Tab・Shift+Tab・Ctrl/Cmd+B・I・K は、
//   エンジンに打たせず、名前だけを送る（`seq` つき）。何をするかは本体が決める。変換の間は、どれも送らない。
// - 打ちながらの書式（TJ-9d。v03 の 6.2 の `rule`・8.5 の 10）: 変換でない1字の入力と、変換の確定（と、ためた字）の後に、
//   入った字の末が引き金の字（空白・NBSP・`*`・`_`・`` ` ``）で選びに幅が無ければ、`key: 'rule'` を送る。当たるかは本体が
//   決める。`after_rule` の付いた打ち始めでは、まだ何もしていない時の Backspace を `key: 'undo'` にする。
// - 書式を残した貼り付け（TJ-9d。8.5 の 11）: `text/html` を DOM を作らずに読み（paste-read.ts）、貼る形にできて、選びが
//   1つの区間の中なら、`text` → `sel` → `paste` を送る。ほかは、上の素の文字の貼り付けのまま。
// - 空の区間の変換（TJ-9d。8.5 の 3）: 変換の始まりの選びが空の区間で、エンジンが確定の字を隣の区間に入れた時は、その字を
//   空の区間へ移す。

import { readClipboard } from './paste-read'
import { SLIDE_LIMITS, type SlideFrameMessage, type SlideKey, type SlideTextSel } from './protocol'

/** 打鍵をまとめる間（4.3 の 5）。 */
export const TEXT_BATCH_MS = 300
/** 選びを送る間（6.2。100 ms に1回まで）。 */
export const SEL_INTERVAL_MS = 100
/** 構造を変えるキー（送った後、次の `text_start` までに打った字を、枠がためる。6.2）。 */
export const STRUCT_WAIT_KEYS: ReadonlySet<SlideKey> = new Set([
  'enter',
  'shift_enter',
  'back_edge',
  'del_edge',
  'tab',
  'shift_tab',
  // 書式も、描き直してから打ち直す（打った字が、描き直しの前の DOM に入って消えないように）。
  'bold',
  'italic',
  'link',
  // 打ちながらの書式（TJ-9d）: 当たれば描き直す。
  'rule',
])
/** 打ちながらの書式の引き金の字（6.2 の `rule`）。 */
const RULE_TRIGGER = /[ \u00a0*_`]$/
/** 文字の中の、最初の引き金の字。 */
const RULE_TRIGGER_ANY = /[ \u00a0*_`]/
/** 押しても `after_rule` を消さないキー（修飾キーだけ）。 */
const BARE_MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'])
const RUN_MARK = /^bp:(\d{1,9}):(\d{1,6})$/
const NBSP = ' '

/** 通す入力の種類（4.3 の 4）。 */
export const ALLOWED_INPUT = new Set([
  'insertText',
  'insertReplacementText',
  'insertCompositionText',
  'deleteCompositionText',
  'insertFromComposition',
  'deleteContentBackward',
  'deleteContentForward',
  'deleteWordBackward',
  'deleteWordForward',
  'deleteByCut',
  'insertFromPaste',
])
/** 変換の途中の種類（断れない。打った後に確かめる）。 */
const COMPOSITION_INPUT = new Set(['insertCompositionText', 'deleteCompositionText', 'insertFromComposition'])

export interface TextSessionDeps {
  send(msg: SlideFrameMessage): void
  nonce: string
  seq: number
  el: HTMLElement
  /** 骨組みが崩れた・送れない大きさになった。呼ぶ側が、知らせて（`text_end`）やめる。 */
  abort(): void
  /** `STRUCT_WAIT_KEYS` の名前か `paste` を送った（呼ぶ側が、次の `text_start` か `key_none` まで字をためる）。 */
  keySent?(key: SlideKey | 'paste'): void
  /** 打ちながらの書式で書いた直後の打ち始め（`text_start` の `after_rule`）。 */
  afterRule?: boolean
  now?(): number
}

export interface TextSession {
  /**
   * 受け口を外す。`send`: 残りを送り、`busy` を off に。`drop`: 残りは送らず（骨組みが崩れた）、`busy` を off に。
   * `silent`: 何も送らない（次の描きが来た。古い描きの答えは送らない）。
   */
  finish(how: 'send' | 'drop' | 'silent'): void
  /** 区間の番号（テスト用）。 */
  runs(): number[]
  /** 今の選び（1つの区間の中でなければ run は null）。 */
  sel(): SlideTextSel | { run: null; from: 0; to: 0 }
  /** 今の選びを、変わっていなくても送る（`text_end` の前）。 */
  sendSel(): void
  /** 選びを区間の中に置く。その区間が無い・位置が合わなければ false（呼ぶ側が末尾に置く）。 */
  place(sel: SlideTextSel): boolean
  /**
   * カーソルの位置に、普通の入力として文字を入れる（ためた字）。途中の引き金の字で `rule` を送ったら、そこで止めて、
   * 入れていない残りを返す（呼ぶ側が、次の答えまでまたためる）。
   */
  insert(text: string): string
}

/** 直している要素が、`li`・`td`・`th` の中（自分を含む）か（Tab を取るか。6.2）。 */
export const tabbable = (el: Element) => el.closest('li, td, th') !== null

/**
 * 位置から前（`back`）・後へ、直している要素の中をたどり、文字より先に当たるもの。`br`: `<br>`。`head`: 要素の頭。`text`:
 * 文字。`end`: 要素の終わり。印のコメント・空白だけの文字の節（区間でないもの）・要素の境目は越える。
 */
export function walkFrom(
  root: Element,
  node: Node,
  offset: number,
  back: boolean,
  isRunText: (t: Text) => boolean,
): 'br' | 'head' | 'text' | 'end' {
  if (node.nodeType === Node.TEXT_NODE && (back ? offset > 0 : offset < (node as Text).length)) return 'text'
  const at = document.createRange()
  at.setStart(node, offset)
  const leaves: Node[] = []
  const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeType === Node.TEXT_NODE || isBr(n)) leaves.push(n)
  const index = (n: Node) => Array.prototype.indexOf.call(n.parentNode?.childNodes ?? [], n) as number
  const order = back ? leaves.reverse() : leaves
  for (const n of order) {
    const parent = n.parentNode
    if (!parent) continue
    // 前へ: 節の終わりがカーソル以前。後へ: 節の頭がカーソル以後。
    const side = back ? at.comparePoint(parent, index(n) + 1) <= 0 : at.comparePoint(parent, index(n)) >= 0
    if (!side) continue
    if (isBr(n)) return 'br'
    const t = n as Text
    if (t.length === 0) continue
    // 区間でない空白だけの節（タグの間の改行など）は、見えないので越える。
    if (!isRunText(t) && t.data.trim() === '') continue
    return 'text'
  }
  return back ? 'head' : 'end'
}

interface Slot {
  run: number
  mark: Comment
  /** 最後に送った文字（最初は、描いた時の文字）。 */
  sent: string
}

/** 印の番号。この描きの印でなければ null。 */
function markRun(n: Node, seq: number): number | null {
  if (n.nodeType !== Node.COMMENT_NODE) return null
  const m = RUN_MARK.exec((n as Comment).data)
  return m && Number(m[1]) === seq ? Number(m[2]) : null
}

/** 印の次に続く文字の節（0 個以上）。 */
function textAfter(mark: Comment): Text[] {
  const out: Text[] = []
  for (let n = mark.nextSibling; n && n.nodeType === Node.TEXT_NODE; n = n.nextSibling) out.push(n as Text)
  return out
}

/**
 * 印の直前に続く文字の節のうち、打ち始めに無かったもの（`initial` に無い）。前をたどって、打ち始めにあった節かほかの印に
 * 当たったら、その区間の物ではない（ほかの印の後ろなら、その区間の末）。Chromium は、空の区間の日本語の変換を、印の前に
 * 入れる（TJ-9b の最初の確かめ 1。仕様 8.5 の 3 の決め A）。
 */
function textBefore(mark: Comment, initial: ReadonlySet<Node>): Text[] {
  const out: Text[] = []
  let n = mark.previousSibling
  for (; n && n.nodeType === Node.TEXT_NODE && !initial.has(n); n = n.previousSibling) out.unshift(n as Text)
  if (n && n.nodeType === Node.COMMENT_NODE) return []
  return out
}

const isBr = (n: Node) => n.nodeType === Node.ELEMENT_NODE && (n as Element).localName === 'br'

/**
 * 前に送った文字 `sent` と、今の DOM の文字 `now` から、送る文字を作る。前後の同じ所（NBSP と空白は同じと見る。前の文字の
 * 方を残す）を除いた、変わった所だけ、NBSP を空白にする。
 */
export function textToSend(sent: string, now: string): string {
  const same = (a: string | undefined, b: string | undefined) => a === b || (a === ' ' && b === NBSP)
  let p = 0
  while (p < sent.length && p < now.length && same(sent[p], now[p])) p++
  let s = 0
  while (s < sent.length - p && s < now.length - p && same(sent[sent.length - 1 - s], now[now.length - 1 - s])) s++
  return sent.slice(0, p) + now.slice(p, now.length - s).replaceAll(NBSP, ' ') + sent.slice(sent.length - s)
}

export function startTextSession(deps: TextSessionDeps): TextSession {
  const { el, seq, nonce } = deps
  const slots = new Map<Comment, Slot>()
  /** 骨組み: 区間の文字の節のほかの、節の並び（印の無い文字の節は、その時の文字も）。 */
  let skeleton: Array<{ node: Node; data: string | null }> = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let composing = false
  let busy = false
  let done = false
  const now = deps.now ?? (() => performance.now())
  /** 最後に送った選び（`run:from:to`）と時刻、待っている送り。 */
  let sentSel = ''
  let selAt = Number.NEGATIVE_INFINITY
  let selTimer: ReturnType<typeof setTimeout> | null = null
  /** 打ちながらの書式の直後で、まだ何もしていない（次の Backspace を取り消しにする。6.2）。 */
  let afterRule = deps.afterRule === true
  /** 変換の始まりの、選びの入る区間（幅なし）と、各区間の文字（8.5 の 3。確定の後に空の区間へ移すため）。 */
  let compStart: { s: Slot | null; texts: Map<Slot, string> } | null = null

  const walk = (): Node[] => {
    const out: Node[] = []
    const w = document.createTreeWalker(el, NodeFilter.SHOW_ALL)
    for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n)
    return out
  }
  /** 打ち始めにあった節。 */
  const initial: ReadonlySet<Node> = new Set(walk())
  const lead = (mark: Comment) => textBefore(mark, initial)
  /** 区間の文字の節: 印の前の、打ち始めに無かった分 + 印の後ろ（この順。仕様 8.5 の 3）。 */
  const textsOf = (mark: Comment): Text[] => [...lead(mark), ...textAfter(mark)]

  /** 区間の文字の節（印の次に続くもの）の集まり。 */
  const slotTexts = () => {
    const set = new Set<Node>()
    for (const s of slots.values()) for (const t of textsOf(s.mark)) set.add(t)
    return set
  }

  const shape = () => {
    const texts = slotTexts()
    return walk()
      .filter((n) => !texts.has(n))
      .map((n) => ({ node: n, data: n.nodeType === Node.TEXT_NODE ? (n as Text).data : null }))
  }

  // 打ち始めの覚え。
  for (const n of walk()) {
    const run = markRun(n, seq)
    if (run !== null && !Array.from(slots.values()).some((s) => s.run === run)) {
      const mark = n as Comment
      slots.set(mark, {
        run,
        mark,
        sent: textAfter(mark)
          .map((t) => t.data)
          .join(''),
      })
    }
  }
  skeleton = shape()

  /** 骨組みが打ち始めと同じか（エンジンが足した・外した `<br>` は数えない）。 */
  const intact = () => {
    const a = skeleton.filter((x) => !isBr(x.node))
    const b = shape().filter((x) => !isBr(x.node))
    if (a.length !== b.length) return false
    return a.every((x, i) => x.node === b[i]?.node && x.data === b[i]?.data)
  }

  /** 位置が入る区間（無ければ null）。 */
  const slotAt = (node: Node, offset: number): Slot | null => {
    if (!el.contains(node)) return null
    const ofText = (t: Node | null | undefined): Slot | null => {
      if (!t || t.nodeType !== Node.TEXT_NODE) return null
      let p: Node | null = t.previousSibling
      while (p && p.nodeType === Node.TEXT_NODE) p = p.previousSibling
      if (p && p.nodeType === Node.COMMENT_NODE) return slots.get(p as Comment) ?? null
      // 印の前の、エンジンが入れた文字（textBefore）: 後ろへたどって、すぐ当たる印。
      let n: Node | null = t.nextSibling
      while (n && n.nodeType === Node.TEXT_NODE) n = n.nextSibling
      if (!n || n.nodeType !== Node.COMMENT_NODE) return null
      const s = slots.get(n as Comment)
      return s && lead(s.mark).includes(t as Text) ? s : null
    }
    if (node.nodeType === Node.TEXT_NODE) return ofText(node)
    // 要素の中の位置: 前へ、文字の節と `<br>` を越えて、最初に当たる印。
    for (let p: Node | null | undefined = node.childNodes[offset - 1]; p; p = p.previousSibling) {
      if (p.nodeType === Node.COMMENT_NODE) return slots.get(p as Comment) ?? null
      if (p.nodeType !== Node.TEXT_NODE && !isBr(p)) break
    }
    // 印の前（全部を選んだ時の頭など）: 後へ、空の文字の節と `<br>` を越えて、すぐ当たる印。
    for (let n: Node | null | undefined = node.childNodes[offset]; n; n = n.nextSibling) {
      if (n.nodeType === Node.COMMENT_NODE) return slots.get(n as Comment) ?? null
      if (!isBr(n) && n.nodeType !== Node.TEXT_NODE) break
    }
    return ofText(node.childNodes[offset])
  }

  /** 区間の中の、位置の字数（区間の頭から）。区間の文字の節の外なら null。 */
  const posIn = (s: Slot, node: Node, offset: number): number | null => {
    const texts = textsOf(s.mark)
    let before = 0
    for (const t of texts) {
      if (t === node) return before + offset
      before += t.length
    }
    if (node !== s.mark.parentNode) return null
    const kids = Array.from(node.childNodes)
    const i = kids.indexOf(s.mark)
    const leadTexts = lead(s.mark)
    if (offset <= i) {
      // 印の前の位置: 間が `<br>` と文字の節だけなら、印の前の文字のうち、その位置より前の字数。
      const between = kids.slice(offset, i)
      if (!between.every((k) => isBr(k) || k.nodeType === Node.TEXT_NODE)) return null
      if (
        between.some((k) => k.nodeType === Node.TEXT_NODE && (k as Text).data !== '' && !leadTexts.includes(k as Text))
      )
        return null
      const after = between.reduce((a, k) => a + (k.nodeType === Node.TEXT_NODE ? (k as Text).length : 0), 0)
      return leadTexts.reduce((a, t) => a + t.length, 0) - after
    }
    let n = leadTexts.reduce((a, t) => a + t.length, 0)
    for (const k of kids.slice(i + 1, offset)) {
      if (k.nodeType === Node.TEXT_NODE) n += (k as Text).length
      else if (!isBr(k)) return null
    }
    return n
  }

  const setBusy = (on: boolean) => {
    if (busy === on) return
    busy = on
    deps.send({ type: 'busy', nonce, seq, on })
  }

  const current = (s: Slot) =>
    textsOf(s.mark)
      .map((t) => t.data)
      .join('')

  /** 変わった区間を送る。骨組みが崩れた（`input` の無い変更でも）・送れない大きさなら、送らずに false。 */
  const flush = (): boolean => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    if (!intact()) return false
    for (const s of slots.values()) {
      const now = current(s)
      if (now === s.sent) continue
      const after = textToSend(s.sent, now)
      if (after === s.sent) continue
      if (after.length > SLIDE_LIMITS.textChars) return false
      deps.send({ type: 'text', nonce, seq, run: s.run, before: s.sent, after })
      s.sent = after
    }
    if (!composing) setBusy(false)
    return true
  }

  const schedule = () => {
    if (composing || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (done) return
      if (!flush()) deps.abort()
    }, TEXT_BATCH_MS)
  }

  /** 今の範囲（エンジンの言う範囲。無ければ選んだ範囲）を、区間と字数の位置にする。同じ1つの区間の中でなければ null。 */
  const spanOf = (e: InputEvent | null): { s: Slot; from: number; to: number; told: boolean } | null => {
    let list: AbstractRange[] = e ? e.getTargetRanges() : []
    const told = list.length > 0
    if (!told) {
      const sel = getSelection()
      list = sel && sel.rangeCount > 0 ? [sel.getRangeAt(0)] : []
    }
    const r = list[0]
    if (!r || list.length > 1) return null
    const s = slotAt(r.startContainer, r.startOffset)
    if (!s || s !== slotAt(r.endContainer, r.endOffset)) return null
    const from = posIn(s, r.startContainer, r.startOffset)
    const to = posIn(s, r.endContainer, r.endOffset)
    if (from === null || to === null || from > to) return null
    return { s, from, to, told }
  }

  /** 区間の [from, to) を文字に置き換え、カーソルをその後に置く（節は増やさない。印は残す）。 */
  const replaceIn = (s: Slot, from: number, to: number, insert: string) => {
    const texts = textsOf(s.mark)
    const full = texts.map((t) => t.data).join('')
    let first = texts[0]
    if (!first) first = document.createTextNode('')
    // 文字は、いつも印の後ろの1つの節に（印の前にエンジンが入れた分も、ここで後ろへ移す）。
    if (first.previousSibling !== s.mark) s.mark.after(first)
    // 見た目の空白を保つ（端と、空白の隣の空白は、エンジンと同じくノーブレークスペースに。送る時に空白に戻す）。
    const head = full.slice(0, from)
    const tail = full.slice(to)
    let ins = ''
    for (let i = 0; i < insert.length; i++) {
      const c = insert[i] as string
      const prev = i === 0 ? head.at(-1) : ins.at(-1)
      const next = i === insert.length - 1 ? tail[0] : insert[i + 1]
      const edge = prev === undefined || next === undefined || prev === ' ' || prev === NBSP || next === ' '
      ins += c === ' ' && edge ? NBSP : c
    }
    first.data = head + ins + tail
    for (const t of texts) if (t !== first) t.remove()
    getSelection()?.collapse(first, head.length + ins.length)
  }

  const segmenter = (g: 'grapheme' | 'word') => new Intl.Segmenter(undefined, { granularity: g })

  /** 範囲の無い消しの、消す範囲（区間の中で止める）。 */
  const extend = (text: string, at: number, type: string): [number, number] => {
    const back = type.endsWith('Backward')
    if (type.startsWith('deleteWord')) {
      const words = Array.from(segmenter('word').segment(text))
      if (back) {
        let p = at
        while (p > 0 && /\s/.test(text[p - 1] as string)) p--
        const w = words.find((x) => x.index < p && p <= x.index + x.segment.length)
        return [w ? w.index : p, at]
      }
      let p = at
      while (p < text.length && /\s/.test(text[p] as string)) p++
      const w = words.find((x) => x.index <= p && p < x.index + x.segment.length)
      return [at, w ? w.index + w.segment.length : p]
    }
    let lo = 0
    let hi = text.length
    for (const g of segmenter('grapheme').segment(text)) {
      if (g.index < at) lo = g.index
      if (g.index >= at + (back ? 0 : 1) && g.index < hi) hi = g.index
    }
    return back ? [at > 0 ? lo : at, at] : [at, at < text.length ? hi : at]
  }

  const onBeforeInput = (e: InputEvent) => {
    const wasRule = afterRule
    afterRule = false
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault()
      const undo = e.inputType === 'historyUndo'
      editKey(undo ? 'undo' : 'redo')
      // 書式の直後の取り消しは、本体が直し直すので、Backspace と同じく字をためる。
      if (undo && wasRule && !done) deps.keySent?.('undo')
      return
    }
    if (!ALLOWED_INPUT.has(e.inputType)) {
      e.preventDefault()
      return
    }
    // 変換の途中は断れない（エンジンに任せ、打った後に骨組みを確かめる）。
    if (COMPOSITION_INPUT.has(e.inputType)) return
    // ほかは、エンジンには打たせず、同じ区間の文字の節だけを書き換える（節を割らせない。4.3 の 4。エンジンにより、区間の
    // 文字を全部消すと印のコメントまで消す）。
    e.preventDefault()
    if (done) return
    const span = spanOf(e)
    if (!span) return
    let { from, to } = span
    if (e.inputType.startsWith('delete')) {
      if (from === to) {
        // エンジンが言う消す範囲が空（要素の頭で Backspace など）: 何も消さない。
        if (span.told) return
        ;[from, to] = extend(current(span.s), from, e.inputType)
      }
      if (from === to) return
      replaceIn(span.s, from, to, '')
    } else {
      const data = e.data ?? e.dataTransfer?.getData('text/plain') ?? ''
      replaceIn(span.s, from, to, data.replace(/\r\n|\r|\n/g, ' '))
      onInput()
      // 変換でない1字の後（6.2 の `rule`）。
      if (e.inputType === 'insertText' && oneChar(data)) ruleIfTrigger(data)
      return
    }
    onInput()
  }

  /** 1字（書記素1つ）か。 */
  const oneChar = (text: string) => {
    const it = segmenter('grapheme').segment(text)[Symbol.iterator]()
    return !it.next().done && it.next().done === true
  }

  /** 入った字の末が引き金の字で、選びに幅が無ければ `rule` を送る（当たるかは本体が決める）。 */
  const ruleIfTrigger = (text: string): boolean => {
    if (done || composing || !RULE_TRIGGER.test(text)) return false
    if (!getSelection()?.isCollapsed) return false
    editKey('rule')
    return !done
  }

  const onInput = () => {
    if (done) return
    if (!intact()) {
      deps.abort()
      return
    }
    setBusy(true)
    schedule()
  }

  const onCompositionStart = () => {
    afterRule = false
    if (!composing) {
      const span = spanOf(null)
      const texts = new Map<Slot, string>()
      for (const s of slots.values()) texts.set(s, current(s))
      compStart = { s: span && span.from === span.to ? span.s : null, texts }
    }
    composing = true
    if (timer !== null) clearTimeout(timer)
    timer = null
    setBusy(true)
  }
  const onCompositionEnd = (e: CompositionEvent) => {
    composing = false
    const data = e.data ?? ''
    // 確定の `input` は、エンジンにより compositionend の前・後。どちらでも、ここから数えて送る。
    setTimeout(() => {
      if (done || composing) return
      if (!intact()) {
        deps.abort()
        return
      }
      settle()
      // 変換の確定の後（6.2 の `rule`）。
      if (data && RULE_TRIGGER.test(data)) {
        const sel = getSelection()
        if (sel?.isCollapsed) {
          editKey('rule')
          return
        }
      }
      schedule()
    }, 0)
  }

  /** 変換の後: 印の前にエンジンが入れた文字を、印の後ろへ移す（カーソルの位置は字数で保つ）。 */
  const settle = () => {
    if (composing) return
    const start = compStart
    compStart = null
    const moving = [...slots.values()].filter((s) => lead(s.mark).length > 0)
    if (moving.length > 0) {
      // 選びは字数で覚え、全部を移した後に戻す（別の区間を移すと、選びがそこへ動くため）。
      const span = spanOf(null)
      for (const s of moving) {
        const full = current(s)
        replaceIn(s, 0, full.length, full)
      }
      if (span) {
        const a = pointIn(span.s, span.from)
        const b = pointIn(span.s, span.to)
        if (a && b) getSelection()?.setBaseAndExtent(a[0], a[1], b[0], b[1])
      }
    }
    if (start) moveIntoEmpty(start)
  }

  /**
   * 8.5 の 3 の決め: 変換の始まりの選びの区間 S が、始まりに空で今も空、ほかの区間のうち1つだけが変わり、それが S より前で
   * 「始まりの文字 + X」、または S より後で「X + 始まりの文字」なら、X を S へ移す（カーソルは X の後ろ）。ほかの形は動かさない。
   */
  const moveIntoEmpty = (start: { s: Slot | null; texts: Map<Slot, string> }) => {
    const S = start.s
    if (!S || start.texts.get(S) !== '' || current(S) !== '') return
    const list = [...slots.values()]
    const changed = list.filter((s) => start.texts.get(s) !== current(s))
    const t = changed[0]
    if (changed.length !== 1 || !t) return
    const was = start.texts.get(t)
    if (was === undefined) return
    const now = current(t)
    const before = list.indexOf(t) < list.indexOf(S)
    if (before && now.length > was.length && now.startsWith(was)) {
      const x = now.slice(was.length)
      replaceIn(t, was.length, now.length, '')
      replaceIn(S, 0, 0, x)
    } else if (!before && now.length > was.length && now.endsWith(was)) {
      const x = now.slice(0, now.length - was.length)
      replaceIn(t, 0, x.length, '')
      replaceIn(S, 0, 0, x)
    }
  }

  const onPaste = (e: ClipboardEvent) => {
    e.preventDefault()
    afterRule = false
    if (done) return
    const raw = e.clipboardData?.getData('text/plain') ?? ''
    const span = spanOf(null)
    // 書式を残す貼り付け（8.5 の 11）: 貼る形にできて、選びが1つの区間の中なら、本体へ送る（HTML の文字は送らない）。
    if (span) {
      const body = readClipboard(e.clipboardData?.getData('text/html') ?? '', raw)
      if (body) {
        if (!flush()) {
          deps.abort()
          return
        }
        sendSel()
        deps.send({ type: 'paste', nonce, seq, ...body })
        deps.keySent?.('paste')
        return
      }
    }
    // 素の文字だけ（書式は捨てる。改行は空白に）。
    const text = raw.replace(/\r\n|\r|\n/g, ' ')
    if (!text || !span) return
    replaceIn(span.s, span.from, span.to, text)
    onInput()
  }
  const onDrop = (e: DragEvent) => e.preventDefault()
  const onMouseDown = () => {
    afterRule = false
  }

  /** 今の選び（6.2 の `sel`）。 */
  const selNow = (): SlideTextSel | { run: null; from: 0; to: 0 } => {
    const span = spanOf(null)
    return span ? { run: span.s.run, from: span.from, to: span.to } : { run: null, from: 0, to: 0 }
  }

  const sendSel = () => {
    if (selTimer !== null) clearTimeout(selTimer)
    selTimer = null
    if (done) return
    const v = selNow()
    sentSel = `${v.run}:${v.from}:${v.to}`
    selAt = now()
    deps.send({ type: 'sel', nonce, seq, ...v })
  }

  /** 選びが変わった（100 ms に1回まで。間の分は最後にまとめる）。変換の間は送らない（確定の後に送る）。 */
  const onSelectionChange = () => {
    if (done || composing || selTimer !== null) return
    const v = selNow()
    if (`${v.run}:${v.from}:${v.to}` === sentSel) return
    const wait = selAt + SEL_INTERVAL_MS - now()
    if (wait <= 0) sendSel()
    else selTimer = setTimeout(sendSel, wait)
  }

  /** 名前を送る: たまった `text` → 今の `sel` → `key`（6.2）。 */
  const editKey = (key: SlideKey) => {
    if (!flush()) {
      deps.abort()
      return
    }
    sendSel()
    deps.send({ type: 'key', nonce, seq, key })
    if (STRUCT_WAIT_KEYS.has(key)) deps.keySent?.(key)
  }

  /** キー → 名前（6.2 の表）。取らないキーは null（今の動きのまま）。 */
  const keyName = (e: KeyboardEvent): SlideKey | null => {
    const mod = e.ctrlKey || e.metaKey
    if (mod) {
      if (e.shiftKey && e.key.toLowerCase() !== 'z') return null
      switch (e.key.toLowerCase()) {
        case 'z':
          return e.shiftKey ? 'redo' : 'undo'
        case 'y':
          return e.ctrlKey && !e.metaKey ? 'redo' : null
        case 'b':
          return 'bold'
        case 'i':
          return 'italic'
        case 'k':
          return 'link'
        default:
          return null
      }
    }
    switch (e.key) {
      case 'Enter':
        return e.shiftKey ? 'shift_enter' : 'enter'
      case 'Tab':
        return tabbable(el) ? (e.shiftKey ? 'shift_tab' : 'tab') : null
      case 'Backspace':
      case 'Delete': {
        if (e.shiftKey) return null
        const sel = getSelection()
        if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null
        const r = sel.getRangeAt(0)
        if (!el.contains(r.startContainer)) return null
        const texts = slotTexts()
        const back = e.key === 'Backspace'
        const hit = walkFrom(el, r.startContainer, r.startOffset, back, (t) => texts.has(t))
        if (back) return hit === 'br' || hit === 'head' ? 'back_edge' : null
        return hit === 'br' ? 'del_edge' : null
      }
      default:
        return null
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const wasRule = afterRule
    // 変換の間（keyCode 229 は、Safari などで変換を確定する Enter）は、どれも送らない。
    if (e.isComposing || composing || e.keyCode === 229) {
      afterRule = false
      return
    }
    if (afterRule && !BARE_MODIFIERS.has(e.key)) {
      afterRule = false
      // 打ちながらの書式の直後の Backspace: 書式を取り消す（6.2。今の型の「直後の Backspace で戻る」と同じ）。
      if (e.key === 'Backspace' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        if (done) return
        editKey('undo')
        // 戻した後、本体が直し直す（`text_start`）か `key_none` を返すまで、打った字をためる（古い DOM に入れない）。
        if (!done) deps.keySent?.('undo')
        return
      }
    }
    if (e.altKey) return
    const key = keyName(e)
    if (key === null) return
    e.preventDefault()
    e.stopPropagation()
    if (done) return
    editKey(key)
    // 書式の直後の Ctrl/Cmd+Z: 本体が直し直す（`text_start`）か `key_none` を返すまで、打った字をためる。
    if (key === 'undo' && wasRule && !done) deps.keySent?.('undo')
  }

  el.addEventListener('beforeinput', onBeforeInput)
  el.addEventListener('input', onInput)
  el.addEventListener('compositionstart', onCompositionStart)
  el.addEventListener('compositionend', onCompositionEnd)
  el.addEventListener('paste', onPaste)
  el.addEventListener('drop', onDrop)
  el.addEventListener('keydown', onKeyDown)
  el.addEventListener('mousedown', onMouseDown)
  document.addEventListener('selectionchange', onSelectionChange)

  /** 区間の位置 → 節と中の位置（印の次の文字の節。無ければ印の後ろ）。 */
  const pointIn = (s: Slot, at: number): [Node, number] | null => {
    const texts = textsOf(s.mark)
    let rest = at
    for (const t of texts) {
      if (rest <= t.length) return [t, rest]
      rest -= t.length
    }
    if (rest !== 0) return null
    const parent = s.mark.parentNode
    if (!parent) return null
    return [parent, Array.from(parent.childNodes).indexOf(s.mark) + 1]
  }

  return {
    finish(how) {
      if (done) return
      composing = false
      // 終わりの前にも、たまった `text` → 今の `sel` の順に送る（6.2。本体が、板のボタンに使う）。
      if (how === 'send') {
        flush()
        sendSel()
      }
      if (how !== 'silent') setBusy(false)
      done = true
      if (timer !== null) clearTimeout(timer)
      timer = null
      el.removeEventListener('beforeinput', onBeforeInput)
      el.removeEventListener('input', onInput)
      el.removeEventListener('compositionstart', onCompositionStart)
      el.removeEventListener('compositionend', onCompositionEnd)
      el.removeEventListener('paste', onPaste)
      el.removeEventListener('drop', onDrop)
      el.removeEventListener('keydown', onKeyDown)
      el.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('selectionchange', onSelectionChange)
      if (selTimer !== null) clearTimeout(selTimer)
      selTimer = null
    },
    runs: () => Array.from(slots.values(), (s) => s.run),
    sel: selNow,
    sendSel,
    place(v) {
      const s = Array.from(slots.values()).find((x) => x.run === v.run)
      if (!s) return false
      const a = pointIn(s, v.from)
      const b = pointIn(s, v.to)
      const sel = getSelection()
      if (!a || !b || !sel) return false
      sel.setBaseAndExtent(a[0], a[1], b[0], b[1])
      return true
    },
    insert(text) {
      if (done || !text) return ''
      afterRule = false
      let rest = text.replace(/\r\n|\r|\n/g, ' ')
      // 引き金の字ごとに区切って入れる。速く打った `**字**x` の最後の `*` も、打った時と同じく本体が判じる。
      while (rest) {
        const span = spanOf(null)
        if (!span) return ''
        const m = RULE_TRIGGER_ANY.exec(rest)
        const end = m ? m.index + 1 : rest.length
        const part = rest.slice(0, end)
        rest = rest.slice(end)
        replaceIn(span.s, span.from, span.to, part)
        onInput()
        if (done) return ''
        if (m && ruleIfTrigger(part)) return rest
      }
      return ''
    },
  }
}
