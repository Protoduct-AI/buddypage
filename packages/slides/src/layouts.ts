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

export const SLOT_NAMES = ['title', 'subtitle', 'body', 'body2', 'image'] as const
export type SlotName = (typeof SLOT_NAMES)[number]

export const SLOT_KINDS = ['line', 'text', 'image'] as const
export type SlotKind = (typeof SLOT_KINDS)[number]

/** 欄の名前 → 欄の種類（型によらず同じ）。 */
export const SLOT_KIND: Readonly<Record<SlotName, SlotKind>> = {
  title: 'line',
  subtitle: 'line',
  body: 'text',
  body2: 'text',
  image: 'image',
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

const M = 64 // 外の余白
const TOP = 176 // 題の下の本文の上端
const BODY_H = SLIDE_HEIGHT - TOP - 48
const COL_GAP = 32
const COL_W = (SLIDE_WIDTH - 2 * M - COL_GAP) / 2 // 560

const headTitle: SlotPlace = {
  slot: 'title',
  box: { x: M, y: 48, w: SLIDE_WIDTH - 2 * M, h: 104 },
  fontSizes: [44, 38, 32],
  lineHeight: 1.2,
  bold: true,
  align: 'left',
}

const text = (slot: SlotName, box: Box): SlotPlace => ({
  slot,
  box,
  fontSizes: [28, 24, 20],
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

export const LAYOUTS: Readonly<Record<LayoutName, LayoutSpec>> = {
  title: {
    name: 'title',
    description: 'Cover: a large title and a subtitle line',
    slots: [
      {
        slot: 'title',
        box: { x: 96, y: 200, w: SLIDE_WIDTH - 192, h: 200 },
        fontSizes: [64, 56, 48],
        lineHeight: 1.15,
        bold: true,
        align: 'center',
      },
      {
        slot: 'subtitle',
        box: { x: 96, y: 416, w: SLIDE_WIDTH - 192, h: 104 },
        fontSizes: [32, 28, 24],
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
        box: { x: 96, y: 240, w: SLIDE_WIDTH - 192, h: 240 },
        fontSizes: [56, 48, 40],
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

export function isLayoutName(v: unknown): v is LayoutName {
  return typeof v === 'string' && Object.hasOwn(LAYOUTS, v)
}

export function isSlotName(v: unknown): v is SlotName {
  return typeof v === 'string' && (SLOT_NAMES as readonly string[]).includes(v)
}

/** 型が見せる欄の名前（読む順）。 */
export function slotsOf(layout: LayoutName): SlotName[] {
  return LAYOUTS[layout].slots.map((s) => s.slot)
}

/** 型の中の欄の位置。型がその欄を見せなければ null。 */
export function placeOf(layout: LayoutName, slot: SlotName): SlotPlace | null {
  return LAYOUTS[layout].slots.find((s) => s.slot === slot) ?? null
}
