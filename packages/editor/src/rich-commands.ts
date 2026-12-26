// 囲み・キャプション・画像の横並びを、画面から入れる・直す操作（TE-3。SPEC_doc_rich_v01 4.1〜4.4）。
//
// どれも ProseMirror の取引（tr）に書くだけの関数。決まり（rules.ts）に合わない形は作らない: 囲みは表のセルに置かない、
// 並びは 24 枚まで、列は 2〜6 か自動、キャプションは normalizeCaption の形。できないときは false を返し、tr を変えない。
//
// 残る危うさ（同時の編集。レビュー TE-3 の1往復め）: y-prosemirror は、節の種類を変えることと包むことを「消して入れ直す」
// として送る。そのため、同じ所を同時に直すと、次のことが起きうる（決まりに合わない形にはならない。見出し・引用の切り替えにも
// 前からある性質）。A が引用を囲みにし B が中で打つ → B の字が消える。2人が同じ2枚を並べる → 並びが2つ・画像が4枚。
// A が並べ B がその画像を消す → 画像が戻る。A が並べ B がキャプションを付ける → キャプションが消える。A が引用にし B が囲みを
// 外す → 段落が二重になる。直すには、包む・種類を変える操作を Yjs の上で「その場で」行う仕組みが要る（別の作業）。
import { Fragment, type Node as PMNode, NodeRange, type ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, type Selection, TextSelection, type Transaction } from '@tiptap/pm/state'
import { findWrapping, liftTarget } from '@tiptap/pm/transform'
import { type CalloutKind, isCalloutKind, isGalleryColumns, MAX_GALLERY_IMAGES, normalizeCaption } from './rules'

const CELL_TYPES = new Set(['tableCell', 'tableHeader'])

interface Found {
  pos: number
  node: PMNode
  depth: number
}

/** 選んだ所の始まりから外へたどって、最初の `name` の節。 */
function ancestor($pos: ResolvedPos, name: string): Found | null {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d)
    if (node.type.name === name) return { pos: $pos.before(d), node, depth: d }
  }
  return null
}

function inCell($pos: ResolvedPos): boolean {
  for (let d = $pos.depth; d > 0; d--) if (CELL_TYPES.has($pos.node(d).type.name)) return true
  return false
}

/** 選んだ所を含むいちばん内側の囲み（無ければ null）。 */
export function calloutAt(sel: Selection): Found | null {
  return ancestor(sel.$from, 'callout')
}

/** 引用の1つ目の段落の頭の印（`[!NOTE]` など。大文字小文字は問わない）。 */
const MARKER = /^\[!(note|tip|important|warning|caution)\]/i

/** 引用の1つ目の段落が `[!NOTE]` などで始まれば、その種類（「囲みに変える」の元。SPEC 4.1 前の文書の直し）。 */
export function quoteMarkerKind(quote: PMNode): CalloutKind | null {
  if (quote.type.name !== 'blockquote') return null
  const first = quote.firstChild
  if (first?.type.name !== 'paragraph') return null
  const lead = first.firstChild
  if (!lead?.isText || !lead.text) return null
  const m = MARKER.exec(lead.text)
  const kind = m?.[1]?.toLowerCase()
  return isCalloutKind(kind) ? kind : null
}

/**
 * 引用（`pos` の位置）を囲みにする。1つ目の段落の頭の印（と、その後ろの空白か改行1つ）を消す。`dropEmpty` なら、印を消して
 * 空になった段落を、ほかに中身があるときに限り消す（ボタンから。Enter から変えたときは、打ち続ける段落として残す）。
 */
function quoteToCallout(tr: Transaction, pos: number, kind: CalloutKind, dropEmpty: boolean): boolean {
  const quote = tr.doc.nodeAt(pos)
  const type = tr.doc.type.schema.nodes.callout
  if (quote?.type.name !== 'blockquote' || !type) return false
  const $pos = tr.doc.resolve(pos)
  if (!$pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, type)) return false
  if (!type.validContent(quote.content)) return false
  tr.setNodeMarkup(pos, type, { ...quote.attrs, kind })
  const first = quote.firstChild
  const lead = first?.firstChild
  const m = lead?.isText && lead.text ? MARKER.exec(lead.text) : null
  if (first && lead && m) {
    const start = pos + 2 // 引用の頭 → 段落の頭
    let end = start + m[0].length
    const rest = lead.text!.slice(m[0].length)
    const spaces = /^[ \t　]*/.exec(rest)![0].length
    end += spaces
    if (spaces === rest.length) {
      // 印の後ろが改行（hardBreak）なら、それも消す。
      const next = first.childCount > 1 ? first.child(1) : null
      if (next?.type.name === 'hardBreak') end += next.nodeSize
    }
    tr.delete(start, end)
    const para = tr.doc.nodeAt(pos + 1)
    const callout = tr.doc.nodeAt(pos)
    if (dropEmpty && para && para.content.size === 0 && callout && callout.childCount > 1) {
      tr.delete(pos + 1, pos + 1 + para.nodeSize)
    }
  }
  return true
}

/**
 * 囲みの種類を決める（ツールバーの「囲み」）。
 * - 囲みの中: その囲みの種類を変える。
 * - 引用の中: その引用を囲みにする（頭の `[!NOTE]` の印があれば消す）。
 * - そのほか: 選んだブロックを囲みで包む。表のセルの中ではできない（囲みはセルに置けない）。
 */
export function setCallout(tr: Transaction, kind: string): boolean {
  if (!isCalloutKind(kind)) return false
  const sel = tr.selection
  const callout = calloutAt(sel)
  if (callout) {
    if (callout.node.attrs.kind !== kind) tr.setNodeMarkup(callout.pos, undefined, { ...callout.node.attrs, kind })
    return true
  }
  if (inCell(sel.$from) || inCell(sel.$to)) return false
  const quote = ancestor(sel.$from, 'blockquote')
  if (quote) return quoteToCallout(tr, quote.pos, kind, true)
  const type = tr.doc.type.schema.nodes.callout
  if (!type) return false
  const range = sel.$from.blockRange(sel.$to)
  if (!range) return false
  const wrapping = findWrapping(range, type, { kind })
  if (!wrapping) return false
  tr.wrap(range, wrapping)
  return true
}

/** 「囲みに変える」（引用の前の小さなボタン）: `pos` の引用を、頭の印の種類の囲みにする。 */
export function convertQuote(tr: Transaction, pos: number): boolean {
  const quote = tr.doc.nodeAt(pos)
  const kind = quote ? quoteMarkerKind(quote) : null
  if (!kind) return false
  return quoteToCallout(tr, pos, kind, true)
}

/**
 * 引用の1つ目の段落に `[!NOTE]` などだけを打って Enter を押した: 引用を囲みにして、その段落を空にする（カーソルはそこ）。
 * 当てはまらなければ false（ふつうの Enter）。
 */
export function calloutFromEnter(tr: Transaction): boolean {
  const sel = tr.selection
  if (!(sel instanceof TextSelection) || !sel.empty) return false
  const { $from } = sel
  const para = $from.parent
  if (para.type.name !== 'paragraph' || $from.parentOffset !== para.content.size) return false
  if ($from.depth < 2) return false
  const quote = $from.node($from.depth - 1)
  if (quote.type.name !== 'blockquote' || $from.index($from.depth - 1) !== 0) return false
  const text = para.textContent.trim()
  const m = MARKER.exec(text)
  if (!m || m[0].length !== text.length) return false
  const pos = $from.before($from.depth - 1)
  const kind = quoteMarkerKind(quote)
  if (!kind) return false
  if (!quoteToCallout(tr, pos, kind, false)) return false
  // 印だけの段落なので、前後の空白も消して空にする。
  const p = tr.doc.nodeAt(pos + 1)
  if (p && p.content.size > 0) tr.delete(pos + 2, pos + 2 + p.content.size)
  tr.setSelection(TextSelection.create(tr.doc, pos + 2))
  return true
}

/** 囲みを外す: 中身を外へ出す（中身はそのまま）。 */
export function unsetCallout(tr: Transaction): boolean {
  const callout = calloutAt(tr.selection)
  if (!callout) return false
  const { pos, node, depth } = callout
  const $start = tr.doc.resolve(pos + 1)
  const $end = tr.doc.resolve(pos + node.nodeSize - 1)
  const range = new NodeRange($start, $end, depth)
  const target = liftTarget(range)
  if (target === null) return false
  tr.lift(range, target)
  return true
}

/** 囲みを引用にする（中身と ID はそのまま）。 */
export function calloutToQuote(tr: Transaction): boolean {
  const callout = calloutAt(tr.selection)
  const type = tr.doc.type.schema.nodes.blockquote
  if (!callout || !type) return false
  const $pos = tr.doc.resolve(callout.pos)
  if (!$pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, type)) return false
  tr.setNodeMarkup(callout.pos, type, { ...callout.node.attrs })
  return true
}

// ---- キャプション ----------------------------------------------------------------------------------------------

function selectedImage(sel: Selection): { pos: number; node: PMNode } | null {
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'image') return null
  return { pos: sel.from, node: sel.node }
}

/** 選んでいる画像のキャプションを直す。空（空白だけ）なら外す。 */
export function setImageCaption(tr: Transaction, caption: string): boolean {
  const image = selectedImage(tr.selection)
  if (!image) return false
  const next = normalizeCaption(caption)
  if ((image.node.attrs.caption ?? null) !== next) tr.setNodeAttribute(image.pos, 'caption', next)
  return true
}

// ---- 画像の横並び ------------------------------------------------------------------------------------------------

/** 選んでいる画像が並びの中にあれば、その並び（`index` は画像の順）。 */
export function galleryOfSelection(sel: Selection): (Found & { index: number }) | null {
  if (!selectedImage(sel)) return null
  const $pos = sel.$from
  if ($pos.parent.type.name !== 'gallery') return null
  return { pos: $pos.before(), node: $pos.parent, depth: $pos.depth, index: $pos.index() }
}

function selectNode(tr: Transaction, pos: number) {
  tr.setSelection(NodeSelection.create(tr.doc, pos))
}

/**
 * 「次の画像と並べる」: 選んでいる画像（並びの外）と、すぐ後ろの画像を、新しい並びにする。すぐ後ろが並びなら、その頭に
 * 入れる（24 枚まで）。画像は選んだまま。
 */
export function joinWithNext(tr: Transaction): boolean {
  const image = selectedImage(tr.selection)
  const type = tr.doc.type.schema.nodes.gallery
  if (!image || !type) return false
  const $pos = tr.doc.resolve(image.pos)
  if ($pos.parent.type.name === 'gallery') return false
  const end = image.pos + image.node.nodeSize
  const next = tr.doc.resolve(end).nodeAfter
  if (!next) return false
  if (next.type.name === 'image') {
    if (!$pos.parent.canReplaceWith($pos.index(), $pos.index() + 2, type)) return false
    tr.replaceWith(image.pos, end + next.nodeSize, type.create({ columns: null }, [image.node, next]))
    selectNode(tr, image.pos + 1)
    return true
  }
  if (next.type.name === 'gallery') {
    if (next.childCount >= MAX_GALLERY_IMAGES) return false
    tr.delete(image.pos, end)
    // 並びは画像1つぶん前へずれた。並びの頭（開きの後ろ）に入れる。
    tr.insert(image.pos + 1, image.node)
    selectNode(tr, image.pos + 1)
    return true
  }
  return false
}

/** 並びの列の数（2〜6 か null＝自動）。選んでいる画像の並びに付ける。 */
export function setGalleryColumns(tr: Transaction, columns: number | null): boolean {
  const gallery = galleryOfSelection(tr.selection)
  if (!gallery || !isGalleryColumns(columns)) return false
  if (gallery.node.attrs.columns !== columns) tr.setNodeAttribute(gallery.pos, 'columns', columns)
  return true
}

/** 並びの中で、選んでいる画像を前（-1）か後ろ（1）へ1つ動かす（引きずらなくても並べ替えられる。WCAG 2.2 の 2.5.7）。 */
export function moveInGallery(tr: Transaction, dir: -1 | 1): boolean {
  const gallery = galleryOfSelection(tr.selection)
  if (!gallery) return false
  const j = gallery.index + dir
  if (j < 0 || j >= gallery.node.childCount) return false
  const image = gallery.node.child(gallery.index)
  const other = gallery.node.child(j)
  const from = tr.selection.from
  if (dir === 1) {
    const otherEnd = from + image.nodeSize + other.nodeSize
    tr.insert(otherEnd, image)
    tr.delete(from, from + image.nodeSize)
    selectNode(tr, from + other.nodeSize)
  } else {
    const otherPos = from - other.nodeSize
    tr.delete(from, from + image.nodeSize)
    tr.insert(otherPos, image)
    selectNode(tr, otherPos)
  }
  return true
}

/** 並びをほどく: 中の画像を、ふつうの画像として並びの所に出す。 */
export function unwrapGallery(tr: Transaction): boolean {
  const gallery = galleryOfSelection(tr.selection)
  if (!gallery) return false
  const { pos, node, depth } = gallery
  const index = gallery.index
  const $start = tr.doc.resolve(pos + 1)
  const $end = tr.doc.resolve(pos + node.nodeSize - 1)
  const range = new NodeRange($start, $end, depth)
  const target = liftTarget(range)
  if (target === null) return false
  tr.lift(range, target)
  // 選んでいた画像を選び直す（並びの開きが消えた分、1つ前）。
  let at = pos
  for (let i = 0; i < index; i++) at += node.child(i).nodeSize
  selectNode(tr, at)
  return true
}

/**
 * 「画像の並び」: ID が `blocks` の画像（続けて入れたもの）を、並びにまとめる。画像が同じ親の中で隣り合っているところ
 * だけをまとめる（2 枚以上。24 枚ごとに分ける）。1つもまとめられなければ false。
 */
export function wrapImagesInGallery(tr: Transaction, blocks: readonly string[]): boolean {
  const type = tr.doc.type.schema.nodes.gallery
  if (!type || blocks.length < 2) return false
  const wanted = new Set(blocks)
  const found: { pos: number; node: PMNode }[] = []
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && wanted.has(node.attrs.id)) found.push({ pos, node })
    return node.type.name !== 'image' && node.type.name !== 'gallery'
  })
  // 隣り合う組に分ける。
  const runs: { pos: number; node: PMNode }[][] = []
  for (const f of found) {
    const run = runs[runs.length - 1]
    const last = run?.[run.length - 1]
    if (run && last && last.pos + last.node.nodeSize === f.pos && run.length < MAX_GALLERY_IMAGES) run.push(f)
    else runs.push([f])
  }
  let done = false
  for (const run of runs.reverse()) {
    if (run.length < 2) continue
    const first = run[0]!
    const last = run[run.length - 1]!
    const $pos = tr.doc.resolve(first.pos)
    if (!$pos.parent.canReplaceWith($pos.index(), $pos.index() + run.length, type)) continue
    tr.replaceWith(
      first.pos,
      last.pos + last.node.nodeSize,
      type.create({ columns: null }, Fragment.from(run.map((r) => r.node))),
    )
    done = true
  }
  return done
}

/** 画像を入れる所が並びで、もう満ちているか（入れる操作は、並びの後ろに入れる）。 */
export function galleryFull(parent: PMNode): boolean {
  return parent.type.name === 'gallery' && parent.childCount >= MAX_GALLERY_IMAGES
}
