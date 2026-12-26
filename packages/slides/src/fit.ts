// はみ出しの見積もり（SPEC v07 5.2）。DOM を使わない（部屋と道具で動く）。
//
// 本文が欄に入らなければ、文字を段階的に小さくし（型の表の `fontSizes`。最後が下限）、それでも入らなければ「はみ出し」。
// エージェントには、書き込みの答えに「はみ出しそう」を返す（TL-3）。画面（TL-4）は、同じ段を使い、はみ出しの印を出す。
// 文字の幅は、ボードの「文字の幅の表」（`@app/board` の `wrapText`。見た目 C の書体 Inter・Noto Sans JP と Helvetica の
// 代わりの Arimo の、いちばん広い幅。行頭・行末の禁則つきの折り返し）を使う。
//
// 組み方（画面もこれに合わせて描く。TL-4・TL-5）:
//   - 段落の高さ = 行の数 × 文字の大きさ × 行の高さ（型の表の lineHeight）。空の段落も1行。
//   - いちばん上の階のブロックの間: BLOCK_GAP_EM。リストの項目の間: ITEM_GAP_EM。
//   - リストは1段ごとに LIST_INDENT_EM 字下げ（印はその中に描く）。
//   - 太字の欄（題）と、太字・コードを含む段落は、幅を BOLD_WIDEN で割って折り返す（太字は英数字が最大 8.2% 広い。
//     Inter・Noto Sans JP の weight 700 と 400 を fontkit で比べた。かな・漢字は広がらないので、そこでは広めに見積もる）。
//   - 改行（Shift+Enter）は行を分ける。
//   - 折り返しは、欄の幅より WRAP_SAFETY_PX だけ狭い幅で決める（ちょうど欄の幅の行を、Chromium は次の行へ送った。
//     全角20字 × 28px = 560px の欄。報告の5章）。
// 精度は TL-1 の報告の5章（Chromium で描いた高さとの比べ。`scripts/measure-browser.ts`）。

import { wrapText } from '@app/board'
import type { DocNode } from '@app/editor'
import type * as Y from 'yjs'
import { type LayoutName, layoutFor, SLOT_KIND, type SlotKind, type SlotName, type SlotPlace } from './layouts'
import type { Theme } from './theme'
import { readSlotNodes, type SlideView } from './yjs'

export const BLOCK_GAP_EM = 0.5
export const ITEM_GAP_EM = 0.25
export const LIST_INDENT_EM = 1.5
export const BOLD_WIDEN = 1.09
export const WRAP_SAFETY_PX = 1
/** グラフの高さの上限（欄の高さに比べた割合）。グラフは欄の幅の半分の高さ（2:1）で、これを越えない（画面も同じに描く）。 */
export const CHART_MAX_SHARE = 0.6

export interface TextStyle {
  /** 欄の幅（px）。 */
  width: number
  fontSize: number
  lineHeight: number
  /** 欄の全部が太字（題）。 */
  bold: boolean
  /** 欄の高さ（px）。グラフの高さの上限に使う。無ければ上限なし。 */
  height?: number
}

const LISTS = new Set(['bulletList', 'orderedList'])

/** 段落・見出しの中の文（改行は "\n"）と、太字・コードを含むか。 */
function inline(node: DocNode): { text: string; wide: boolean } {
  let text = ''
  let wide = false
  for (const c of node.content ?? []) {
    if (c.type === 'hardBreak') text += '\n'
    else if (typeof c.text === 'string') {
      text += c.text
      if (c.marks?.some((m) => m.type === 'bold' || m.type === 'code')) wide = true
    }
  }
  return { text, wide }
}

function paragraphHeight(node: DocNode, width: number, style: TextStyle): number {
  const { text, wide } = inline(node)
  const w = (style.bold || wide ? width / BOLD_WIDEN : width) - WRAP_SAFETY_PX
  const wrapped = wrapText(text, Math.max(1, w), style.fontSize, style.lineHeight)
  return wrapped.height
}

/** ブロックの並びの高さ（px）。`gapEm` はブロックの間。 */
function blocksHeight(nodes: readonly DocNode[], width: number, style: TextStyle, gapEm: number): number {
  let h = 0
  nodes.forEach((n, i) => {
    if (i > 0) h += gapEm * style.fontSize
    h += blockHeight(n, width, style)
  })
  return h
}

function blockHeight(node: DocNode, width: number, style: TextStyle): number {
  if (LISTS.has(node.type)) {
    const inner = width - LIST_INDENT_EM * style.fontSize
    let h = 0
    ;(node.content ?? []).forEach((item, i) => {
      if (i > 0) h += ITEM_GAP_EM * style.fontSize
      h += blocksHeight(item.content ?? [], inner, style, ITEM_GAP_EM)
    })
    return h
  }
  if (node.type === 'paragraph' || node.type === 'heading') return paragraphHeight(node, width, style)
  if (node.type === 'table') return tableHeight(node, width, style)
  // グラフ（TQ-10）: 画面（TQ-12）は、欄の幅の半分の高さ（2:1）で描き、欄の高さの CHART_MAX_SHARE を越えない。
  if (node.type === 'codeBlock') {
    const chart = style.height === undefined ? width / 2 : Math.min(width / 2, style.height * CHART_MAX_SHARE)
    return Math.max(style.fontSize * style.lineHeight, chart)
  }
  // 欄の決まりの外の節。はみ出しの見積もりは、文として1行と数える（検査が先に断る）。
  return style.fontSize * style.lineHeight
}

/** 表（TQ-10）: 行ごとに、いちばん高いセルの高さ（列は同じ幅で割る）。 */
function tableHeight(node: DocNode, width: number, style: TextStyle): number {
  const rows = node.content ?? []
  let cols = 1
  for (const r of rows) cols = Math.max(cols, (r.content ?? []).length)
  const cellWidth = Math.max(1, width / cols)
  let h = 0
  for (const r of rows) {
    let row = style.fontSize * style.lineHeight
    for (const c of r.content ?? []) row = Math.max(row, blocksHeight(c.content ?? [], cellWidth, style, ITEM_GAP_EM))
    h += row
  }
  return h
}

/** 欄の中身の高さの見積もり（px）。空の欄は 0。 */
export function estimateHeight(nodes: readonly DocNode[], style: TextStyle): number {
  if (nodes.length === 0) return 0
  return blocksHeight(nodes, style.width, style, BLOCK_GAP_EM)
}

export interface SlotFit {
  slot: SlotName
  kind: SlotKind
  /** 使う文字の大きさ（px）。画像の欄は 0。 */
  fontSize: number
  /** 型の表の段の番号（0 が既定の大きさ）。 */
  step: number
  /** 下限の大きさでも入らない。 */
  overflow: boolean
  /** その大きさでの高さの見積もり（px）。 */
  height: number
  /** 欄の高さ（px）。 */
  boxHeight: number
}

/** 欄1つの見積もり。型がその欄を見せなければ null。`theme` を書けば、テーマを通した型の表（`layoutFor`。TG-1）で見積もる。 */
export function fitSlot(
  layout: LayoutName,
  slot: SlotName,
  nodes: readonly DocNode[],
  theme?: Pick<Theme, 'space' | 'fonts'>,
): SlotFit | null {
  const place = layoutFor(layout, theme).slots.find((s) => s.slot === slot) ?? null
  if (!place) return null
  return fitPlace(place, nodes)
}

export function fitPlace(place: SlotPlace, nodes: readonly DocNode[]): SlotFit {
  const kind = SLOT_KIND[place.slot]
  const base = { slot: place.slot, kind, boxHeight: place.box.h }
  if (kind === 'image' || place.fontSizes.length === 0) {
    return { ...base, fontSize: 0, step: 0, overflow: false, height: 0 }
  }
  let height = 0
  for (let step = 0; step < place.fontSizes.length; step++) {
    const fontSize = place.fontSizes[step]!
    height = estimateHeight(nodes, {
      width: place.box.w,
      fontSize,
      lineHeight: place.lineHeight,
      bold: place.bold,
      height: place.box.h,
    })
    if (height <= place.box.h) return { ...base, fontSize, step, overflow: false, height }
  }
  const last = place.fontSizes.length - 1
  return { ...base, fontSize: place.fontSizes[last]!, step: last, overflow: true, height }
}

/** スライドの、型が見せる欄ごとの見積もり（読む順）。 */
export function fitSlide(
  doc: Y.Doc,
  slide: Pick<SlideView, 'id' | 'layout'>,
  theme?: Pick<Theme, 'space' | 'fonts'>,
): SlotFit[] {
  return layoutFor(slide.layout, theme).slots.map((place) => fitPlace(place, readSlotNodes(doc, slide.id, place.slot)))
}
