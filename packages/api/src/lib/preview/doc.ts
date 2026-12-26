// 文書の下見（SPEC_thumbs_v01 4.2・5.3）: 最初のタブの、先頭 14 個までのブロック。
//
// 先頭だけを読む（全体をなめない）: タブの本文の先頭の数ブロックだけを素の JSON にし、公開リンクと同じ洗い方（`publicTree`。
// メンションは ID も名前も出さない）を通してから、行の種類と文字にする。
// 知らない部品（新しい文書の部品・ファイルのブロック）は、名前で `callout`・`image`・`file` に当て、当たらなければ `other`。

import { type DocNode, docModel, isNodeType, listTabs, tabBody } from '@app/editor'
import { type DocLine, PREVIEW_LIMITS, type Preview, previewText, PREVIEW_VERSION } from '@app/shared/preview'
import * as Y from 'yjs'
import { plainTextToNodes } from '../../doc/convert/plain'
import { BODY_ROOT_PREFIX, TABS_ROOT, docForm, legacyText } from '../../doc/read/form'
import { type PublicNode, publicTree } from '../../doc/read/public'

/** 段1の素の文字は、先頭のこの字数だけを段落にする（2 KiB の要約に要る分より十分多い）。 */
const PLAIN_HEAD_CHARS = 8_000
/** タブの本文から読むブロックの数（空の段落を飛ばすので、14 より少し多く）。 */
const READ_BLOCKS = 40

const MAX = PREVIEW_LIMITS.docBlocks

/** 名前で当てる、決まりの外の部品（新しい部品が入っても、入らなくても落ちない）。 */
const ALIAS: Record<string, DocLine['t']> = {
  callout: 'callout',
  note: 'callout',
  admonition: 'callout',
  figure: 'image',
  imageCaption: 'image',
  captionedImage: 'image',
  gallery: 'image',
  video: 'file',
  pdf: 'file',
  file: 'file',
  fileBlock: 'file',
  attachment: 'file',
  embed: 'file',
}

/** 節の中の文字を、1行の文字にまとめる（メンションは「＠」、日付はその日付、改行は空白）。 */
function textOf(n: PublicNode | DocNode, budget = { left: PREVIEW_LIMITS.docChars * 2 }): string {
  if (budget.left <= 0) return ''
  if (n.type === 'text') {
    const t = typeof n.text === 'string' ? n.text : ''
    budget.left -= t.length
    return t
  }
  if (n.type === 'mention') return '＠'
  if (n.type === 'date') return typeof n.attrs?.date === 'string' ? n.attrs.date : ''
  if (n.type === 'hardBreak') return ' '
  let out = ''
  for (const c of (n.content ?? []) as (PublicNode | DocNode)[]) {
    if (budget.left <= 0) break
    const part = textOf(c, budget)
    // 段落・項目の境目は空白で区切る。
    out += out && part && c.type !== 'text' && c.type !== 'mention' && c.type !== 'date' ? ` ${part}` : part
  }
  return out
}

function line(t: DocLine['t'], text?: string, done?: boolean): DocLine {
  const out: DocLine = { t }
  const s = text === undefined ? '' : previewText(text, PREVIEW_LIMITS.docChars)
  if (s) out.s = s
  if (done) out.done = true
  return out
}

/** 1つのブロック（洗った後）を、行にして `out` に足す。リストは項目ごとに1行。 */
function pushBlock(n: PublicNode, out: DocLine[]): void {
  if (out.length >= MAX) return
  switch (n.type) {
    case 'heading': {
      const level = typeof n.attrs?.level === 'number' ? n.attrs.level : 6
      out.push(line(level <= 1 ? 'h1' : level === 2 ? 'h2' : 'h3', textOf(n)))
      return
    }
    case 'paragraph': {
      const s = textOf(n)
      // 空の段落は飛ばす（並びの間の空き行は、下見に要らない）。
      if (previewText(s, 1) !== '') out.push(line('p', s))
      return
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      for (const item of n.content ?? []) {
        if (out.length >= MAX) return
        if (n.type === 'taskList') out.push(line('todo', textOf(item), item.attrs?.checked === true))
        else out.push(line(n.type === 'orderedList' ? 'ol' : 'li', textOf(item)))
      }
      return
    case 'blockquote':
      out.push(line('quote', textOf(n)))
      return
    case 'codeBlock':
      out.push(line('code', textOf(n)))
      return
    case 'table':
      out.push(line('table'))
      return
    case 'image':
      out.push(line('image'))
      return
    case 'horizontalRule':
      out.push(line('rule'))
      return
    default:
      out.push(line(ALIAS[n.type] ?? 'other'))
  }
}

/** 素のブロックを、行にして足す。決まりに無い種類は名前で当て、決まりにある種類は公開リンクと同じ洗い方を通す。 */
function pushRaw(node: DocNode, out: DocLine[]): void {
  if (typeof node?.type !== 'string') return
  if (!isNodeType(node.type)) {
    out.push(line(ALIAS[node.type] ?? 'other'))
    return
  }
  const [safe] = publicTree([node])
  // 洗うと消える（添付の無い画像など）ものは、形だけ出す。空の段落と空の並びは飛ばす（TE: 読む側は空を飛ばす）。
  if (!safe) {
    if (node.type !== 'paragraph' && node.type !== 'gallery') out.push(line(node.type === 'image' ? 'image' : 'other'))
    return
  }
  pushBlock(safe, out)
}

/** タブの本文の、先頭の `count` 個の要素だけを素の JSON にする（全体を配列にしない）。 */
function headNodes(frag: Y.XmlFragment, count: number): DocNode[] {
  const out: DocNode[] = []
  // `slice` は先頭から数えて止まる（全体を写さない）。
  for (const child of frag.slice(0, count)) {
    if (!(child instanceof Y.XmlElement)) continue
    try {
      out.push(docModel.toNode(child))
    } catch {
      // 読めないブロックは飛ばす（部屋の読む口と同じ）。
    }
  }
  return out
}

export function docPreview(doc: Y.Doc): Preview | null {
  const out: DocLine[] = []
  if (docForm(doc) === 'plain') {
    const text = legacyText(doc).slice(0, PLAIN_HEAD_CHARS)
    for (const n of plainTextToNodes(text)) {
      if (out.length >= MAX) break
      pushRaw(n, out)
    }
  } else {
    if (!doc.share.has(TABS_ROOT)) return null
    const first = listTabs(doc)[0]
    if (!first) return null
    // 根を作らない: 本文の根が無い（空のタブ）なら、空。
    if (!doc.share.has(`${BODY_ROOT_PREFIX}${first.id}`)) return null
    for (const n of headNodes(tabBody(doc, first.id), READ_BLOCKS)) {
      if (out.length >= MAX) break
      pushRaw(n, out)
    }
  }
  if (out.length === 0) return null
  return { v: PREVIEW_VERSION, kind: 'doc', blocks: out }
}
