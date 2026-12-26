// 型（レイアウト）の表（SPEC v07 5.1・5.2）。1枚のスライド＝型1つ＋欄。位置と大きさは型が決める。
//
// 欄の名前は5つで、名前ごとに欄の種類が決まっている（型が変わっても、同じ名前の欄の決まりは変わらない）:
//   title・subtitle … 1行の文字（`line`）
//   body・body2     … 本文（`text`。段落、箇条書き・番号つき（2段まで）、太字・斜体・リンク・コード）
//   image           … 画像1つ（`image`）
// two_column の左は body、右は body2。だから content → two_column に替えても、本文はそのまま左に残る。
//
// 型を替えても、欄の中身は消さない（隠れるだけ。元の型に戻すと出る）。欄のタブは、スライドの ID と欄の名前で決まる
// （`slotTabId`。yjs.ts の頭の説明）。
//
// 絵の上の位置（px、1280×720）と文字の大きさの段は、はみ出しの見積もり（fit.ts）と画面（TL-4・TL-5）が同じものを使う。
// 画面は、この表と、fit.ts の頭の「組み方」の数（行の高さ、段落の間、字下げ）に合わせて描くこと。

import { SLIDE_HEIGHT, SLIDE_WIDTH } from './limits'
import { SCALE_FACTOR, SPACE_PX } from './theme'

export const SLOT_NAMES = ['title', 'subtitle', 'body', 'body2', 'image'] as const
export type SlotName = (typeof SLOT_NAMES)[number]

/**
 * 欄の種類。`notes` は発表者ノート（TQ-10）の種類で、型の欄には使わない（`SLOT_KIND` に出てこない）。ノートは段落・リスト
 * （2段）・太字・斜体・リンクだけ（表・画像・グラフ・コード・改行の節は入れない）。
 */
export const SLOT_KINDS = ['line', 'text', 'image', 'notes'] as const
export type SlotKind = (typeof SLOT_KINDS)[number]

/** 欄の名前 → 欄の種類（型によらず同じ）。 */
export const SLOT_KIND: Readonly<Record<SlotName, SlotKind>> = {
  title: 'line',
  subtitle: 'line',
  body: 'text',
  body2: 'text',
  image: 'image',
}

/**
 * 発表者ノートの欄（TQ-10。SPEC_parity 5.1）。型には属さず、どのスライドにも1つある。中身の根は、欄と同じ形の文書のタブ
 * `body:<スライドの ID>-notes`。型を替えても動かない。**公開リンクには出さない**（部屋につながる人には届く）。
 */
export const NOTES_SLOT = 'notes' as const
export type NotesSlot = typeof NOTES_SLOT

/** スライドのタブ（根）になる欄の名前の全部: 型の欄5つと、ノート。消す・片づける・写すときは、これを回る。 */
export const TAB_SLOTS = [...SLOT_NAMES, NOTES_SLOT] as const
export type TabSlot = SlotName | NotesSlot

/** タブの欄の名前 → 欄の種類。 */
export const TAB_KIND: Readonly<Record<TabSlot, SlotKind>> = {
  title: 'line',
  subtitle: 'line',
  body: 'text',
  body2: 'text',
  image: 'image',
  notes: 'notes',
}

export const LAYOUT_NAMES = ['title', 'section', 'content', 'two_column', 'image_left', 'image_right'] as const
export type LayoutName = (typeof LAYOUT_NAMES)[number]

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface SlotPlace {
  slot: SlotName
  box: Box
  /** 文字の大きさの段（px）。大きい順。本文が入らなければ次の段へ。最後が下限。画像の欄は空。 */
  fontSizes: readonly number[]
  /** 行の高さ（文字の大きさの倍）。 */
  lineHeight: number
  /** 太字で描く欄（題）。 */
  bold: boolean
  /** 横の寄せ。 */
  align: 'left' | 'center'
}

export interface LayoutSpec {
  name: LayoutName
  /** 画面とエージェントへの短い説明。 */
  description: string
  /** 欄（描く順＝読む順）。 */
  slots: readonly SlotPlace[]
}

/** 型の表を、テーマの余白と文字の大きさから作る（TG-1。SPEC_slides_ext_v01 5.3）。既定のテーマで、今の表と同じ箱になる。 */
function buildLayouts(margin: number, scale: number): Record<LayoutName, LayoutSpec> {
  const M = margin // 外の余白（既定 64）
  const V = Math.round(margin * 0.75) // 上と下の余白（既定 48）
  const TOP = V + 104 + 24 // 題の下の本文の上端（既定 176）
  const BODY_H = SLIDE_HEIGHT - TOP - V
  const COL_GAP = 32
  const COL_W = (SLIDE_WIDTH - 2 * M - COL_GAP) / 2 // 既定 560
  const IN = M + 32 // 表紙と区切りの横の余白（既定 96）
  const sizes = (list: readonly number[]) => list.map((n) => Math.round(n * scale))

  const headTitle: SlotPlace = {
    slot: 'title',
    box: { x: M, y: V, w: SLIDE_WIDTH - 2 * M, h: 104 },
    fontSizes: sizes([44, 38, 32]),
    lineHeight: 1.2,
    bold: true,
    align: 'left',
  }
  const text = (slot: SlotName, box: Box): SlotPlace => ({
    slot,
    box,
    fontSizes: sizes([28, 24, 20]),
    lineHeight: 1.4,
    bold: false,
    align: 'left',
  })
  const image = (box: Box): SlotPlace => ({
    slot: 'image',
    box,
    fontSizes: [],
    lineHeight: 1,
    bold: false,
    align: 'left',
  })
  const left: Box = { x: M, y: TOP, w: COL_W, h: BODY_H }
  const right: Box = { x: M + COL_W + COL_GAP, y: TOP, w: COL_W, h: BODY_H }

  return {
    title: {
      name: 'title',
      description: 'Cover: a large title and a subtitle line',
      slots: [
        {
          slot: 'title',
          box: { x: IN, y: 200, w: SLIDE_WIDTH - 2 * IN, h: 200 },
          fontSizes: sizes([64, 56, 48]),
          lineHeight: 1.15,
          bold: true,
          align: 'center',
        },
        {
          slot: 'subtitle',
          box: { x: IN, y: 416, w: SLIDE_WIDTH - 2 * IN, h: 104 },
          fontSizes: sizes([32, 28, 24]),
          lineHeight: 1.3,
          bold: false,
          align: 'center',
        },
      ],
    },
    section: {
      name: 'section',
      description: 'Section divider: one large title',
      slots: [
        {
          slot: 'title',
          box: { x: IN, y: 240, w: SLIDE_WIDTH - 2 * IN, h: 240 },
          fontSizes: sizes([56, 48, 40]),
          lineHeight: 1.15,
          bold: true,
          align: 'center',
        },
      ],
    },
    content: {
      name: 'content',
      description: 'Title and one body',
      slots: [headTitle, text('body', { x: M, y: TOP, w: SLIDE_WIDTH - 2 * M, h: BODY_H })],
    },
    two_column: {
      name: 'two_column',
      description: 'Title and two bodies side by side (body on the left, body2 on the right)',
      slots: [headTitle, text('body', left), text('body2', right)],
    },
    image_left: {
      name: 'image_left',
      description: 'Title, an image on the left and a body on the right',
      slots: [headTitle, image(left), text('body', right)],
    },
    image_right: {
      name: 'image_right',
      description: 'Title, a body on the left and an image on the right',
      slots: [headTitle, text('body', left), image(right)],
    },
  }
}

/** 既定のテーマの型の表（今までの表。余白 64、文字の大きさ そのまま）。 */
export const LAYOUTS: Readonly<Record<LayoutName, LayoutSpec>> = buildLayouts(64, 1)

/** HTML のスライドの「型」（欄を1つも見せない。TG-1。SPEC_slides_ext_v01 5.1）。 */
export const HTML_LAYOUT = 'html' as const
export type HtmlLayout = typeof HTML_LAYOUT
/** スライドの型の名前の全部（型のスライド＋HTML）。持ち方（`:l` の値）と部屋の検査が使う。 */
export const SLIDE_LAYOUTS = [...LAYOUT_NAMES, HTML_LAYOUT] as const
export type SlideLayout = LayoutName | HtmlLayout

export const isHtmlLayout = (v: unknown): v is HtmlLayout => v === HTML_LAYOUT
export const isSlideLayout = (v: unknown): v is SlideLayout => isHtmlLayout(v) || isLayoutName(v)

const HTML_SPEC = {
  name: HTML_LAYOUT,
  description: 'HTML slide: the look is the slide HTML and CSS (no slots)',
  slots: [],
} as const

const cache = new Map<string, Readonly<Record<LayoutName, LayoutSpec>>>()

/**
 * テーマを通した型の表（5.3。画面と、はみ出しの見積もり `fit.ts` が同じ表を使う）。余白と文字の大きさだけがテーマで変わる。
 * `theme` を書かなければ既定（`LAYOUTS` と同じ）。HTML の型は、欄の無い表。
 */
export function layoutFor(
  layout: SlideLayout,
  theme?: { space: keyof typeof SPACE_PX; fonts: { scale: keyof typeof SCALE_FACTOR } },
): { name: SlideLayout; description: string; slots: readonly SlotPlace[] } {
  if (isHtmlLayout(layout)) return HTML_SPEC
  if (!theme) return LAYOUTS[layout]
  // 確かめていない値（`__proto__` など）は既定に（TG-1 レビュー。表を壊さず、覚えの数も 3 × 3 に収める）
  const space = Object.hasOwn(SPACE_PX, theme.space) ? theme.space : 'normal'
  const scale = Object.hasOwn(SCALE_FACTOR, theme.fonts?.scale) ? theme.fonts.scale : 'normal'
  const key = `${space}|${scale}`
  let table = cache.get(key)
  if (!table) {
    table = buildLayouts(SPACE_PX[space], SCALE_FACTOR[scale])
    cache.set(key, table)
  }
  return table[layout]
}

export function isLayoutName(v: unknown): v is LayoutName {
  return typeof v === 'string' && Object.hasOwn(LAYOUTS, v)
}

export function isSlotName(v: unknown): v is SlotName {
  return typeof v === 'string' && (SLOT_NAMES as readonly string[]).includes(v)
}

/** タブの欄の名前（型の欄かノート）か。 */
export function isTabSlot(v: unknown): v is TabSlot {
  return v === NOTES_SLOT || isSlotName(v)
}

/** 型が見せる欄の名前（読む順）。 */
export function slotsOf(layout: LayoutName): SlotName[] {
  return LAYOUTS[layout].slots.map((s) => s.slot)
}

/** 型の中の欄の位置。型がその欄を見せなければ null。 */
export function placeOf(layout: LayoutName, slot: SlotName): SlotPlace | null {
  return LAYOUTS[layout].slots.find((s) => s.slot === slot) ?? null
}
