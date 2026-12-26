// スライドの下見（SPEC_thumbs_v01 4.2・5.3）: 最初の1枚。型（レイアウト）の欄ごとに、題・副題・本文（段の深さつき）。画像の欄は印だけ。
//
// 読むのは最初の1枚の、型が見せている欄だけ（全部のスライドの中身は読まない。`readSlidesState` は全部の欄を読むので使わず、
// 同じ下の関数 `readSlides`・`slotsOf`・`readSlotNodes` で1枚分だけ読む。隠れた欄・消したスライドは読まない＝同じ決まり）。

import type { DocNode } from '@app/editor'
import { htmlRuns, slideHtmlTitle } from '@app/shared'
import { PREVIEW_LIMITS, type Preview, type SlideSlot, previewText, PREVIEW_VERSION } from '@app/shared/preview'
import {
  isHtmlLayout,
  LAYOUTS,
  type LayoutName,
  readAllSlides,
  readSlideHtml,
  readSlotNodes,
  SLIDES_KEY,
  SLOT_KIND,
  slotsOf,
} from '@app/slides'
import type * as Y from 'yjs'
import { checkedLayoutSlideHtml } from '../../slides/convert'
import { workerHtmlOnly } from '../../slides/gate'

const LINES = PREVIEW_LIMITS.slideLinesPerSlot

function textOf(n: DocNode): string {
  if (n.type === 'text') return typeof n.text === 'string' ? n.text : ''
  if (n.type === 'mention') return '＠'
  if (n.type === 'date') return typeof n.attrs?.date === 'string' ? n.attrs.date : ''
  if (n.type === 'hardBreak') return ' '
  // 入れ子のリストは別の行にするので、ここでは段落の文字だけ。
  if (n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList') return ''
  return (n.content ?? []).map(textOf).join('')
}

function pushLines(nodes: readonly DocNode[], level: number, out: { s: string; level: number }[]): void {
  for (const n of nodes) {
    if (out.length >= LINES) return
    if (n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList') {
      for (const item of n.content ?? []) {
        if (out.length >= LINES) return
        const s = previewText(textOf(item), PREVIEW_LIMITS.slideLineChars)
        if (s) out.push({ s, level: Math.min(3, level) })
        const nested = (item.content ?? []).filter(
          (c) => c.type === 'bulletList' || c.type === 'orderedList' || c.type === 'taskList',
        )
        pushLines(nested, level + 1, out)
      }
      continue
    }
    const s = previewText(textOf(n), PREVIEW_LIMITS.slideLineChars)
    if (s) out.push({ s, level: Math.min(3, level) })
  }
}

/**
 * HTML のスライドの下見（TJ-10）: 題（`slideHtmlTitle`）を `title` の欄に、残りの文字の区間を `body` の欄の行にする（SVG の中の
 * 文字は入れない）。型は `html`。
 */
export function htmlSlidePreview(html: string, count: number): Preview {
  const slots: SlideSlot[] = []
  const title = previewText(slideHtmlTitle(html), PREVIEW_LIMITS.slideLineChars)
  if (title) slots.push({ slot: 'title', lines: [{ s: title, level: 0 }] })
  const lines: { s: string; level: number }[] = []
  let skippedTitle = !title
  for (const run of htmlRuns(html)) {
    if (lines.length >= LINES) break
    if (run.foreign || run.text === null) continue
    const s = previewText(run.text, PREVIEW_LIMITS.slideLineChars)
    if (!s) continue
    // 題に使った文字は、本文に2度出さない（最初の1つだけ）。
    if (!skippedTitle && s === title) {
      skippedTitle = true
      continue
    }
    lines.push({ s, level: 0 })
  }
  if (lines.length > 0) slots.push({ slot: 'body', lines })
  return { v: PREVIEW_VERSION, kind: 'slides', layout: 'html', slots, count }
}

export function slidesPreview(doc: Y.Doc): Preview | null {
  // 根を作らない。
  if (!doc.share.has(SLIDES_KEY)) return null
  // 枚数は、型のスライドも HTML のスライドも数える（TJ-10）。
  const slides = readAllSlides(doc)
  const first = slides[0]
  if (!first) return null
  if (isHtmlLayout(first.layout)) return htmlSlidePreview(readSlideHtml(doc, first.id), slides.length)
  if (!(first.layout in LAYOUTS)) return null
  const layout = first.layout as LayoutName
  // 版 5（TJ-10）: 型のスライドを閉じた後は、型の最初の1枚も、その場で HTML にして下見を作る（文書は変えない）。
  if (workerHtmlOnly()) {
    // 移し替えと同じ確かめに通らない1枚は、下見を作らない（型の下見も出さない。版 5 の画面は型を描かない）。
    const html = checkedLayoutSlideHtml(doc, first.id, layout)
    return html === null ? null : htmlSlidePreview(html, slides.length)
  }
  const slots: SlideSlot[] = []
  for (const name of slotsOf(layout)) {
    const nodes = readSlotNodes(doc, first.id, name)
    if (nodes.length === 0) continue
    if (SLOT_KIND[name] === 'image') {
      slots.push({ slot: name, image: true })
      continue
    }
    const lines: { s: string; level: number }[] = []
    pushLines(nodes, 0, lines)
    if (lines.length > 0) slots.push({ slot: name, lines })
  }
  return { v: PREVIEW_VERSION, kind: 'slides', layout, slots, count: slides.length }
}
