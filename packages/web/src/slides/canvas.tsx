// 1枚のスライドの絵（TL-4）。1280×720 の決まった大きさで組み、画面に合わせて縮める（SPEC v07 5.2）。位置・大きさ・文字の段は
// `@app/slides` の型の表（LAYOUTS）と、はみ出しの見積もり（fitPlace）のまま。組み方（段落の間、リストの字下げ、項目の間）も
// fit.ts の数を CSS の変数で渡す（見積もりと絵がずれないように）。
//
// 縮めるのは、変形（transform）ではなく、位置と文字の大きさに倍率を掛ける形（エディターの位置の計算と、選んだ範囲の絵が
// 変形でずれないように）。
import type { DocNode } from '@app/editor'
import type { DocEditor } from '@app/editor/browser'
import {
  BLOCK_GAP_EM,
  fitPlace,
  ITEM_GAP_EM,
  LAYOUTS,
  LIST_INDENT_EM,
  readSlotNodes,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  SLOT_KIND,
  type SlideView,
  type SlotFit,
  type SlotName,
  type SlotPlace,
} from '@app/slides'
import type { CSSProperties, ReactNode } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import type { GateTarget } from '@/doc/ime-guard'
import { cn } from '@/lib/utils'
import { ImageSlot } from './image-slot'
import { blocks, SlideImage } from './render'
import { SlotEditor } from './slot-editor'

export const slotName = (slot: SlotName) => t(`slides.slot.${slot}`)

/** 組み方の変数（fit.ts の数）。 */
export const typeset = (scale: number): CSSProperties =>
  ({
    '--slide-block-gap': `${BLOCK_GAP_EM}em`,
    '--slide-item-gap': `${ITEM_GAP_EM}em`,
    '--slide-indent': `${LIST_INDENT_EM}em`,
    width: SLIDE_WIDTH * scale,
    height: SLIDE_HEIGHT * scale,
  }) as CSSProperties

export function boxStyle(place: SlotPlace, fit: SlotFit, scale: number): CSSProperties {
  const { x, y, w, h } = place.box
  return {
    left: x * scale,
    top: y * scale,
    width: w * scale,
    height: h * scale,
    // lint-tokens-ignore: スライドの文字の大きさは、型の表（@app/slides の LAYOUTS）の段に倍率を掛けた値（見積もりと同じ数）
    fontSize: fit.fontSize * scale,
    lineHeight: place.lineHeight,
    fontWeight: place.bold ? 700 : undefined,
    textAlign: place.align,
  }
}

/** 型が見せる欄ごとの、中身と見積もり。 */
export function slotsWithFit(doc: Y.Doc, slide: Pick<SlideView, 'id' | 'layout'>) {
  return LAYOUTS[slide.layout].slots.map((place) => {
    const nodes = readSlotNodes(doc, slide.id, place.slot)
    return { place, nodes, fit: fitPlace(place, nodes) }
  })
}

/**
 * 縮めた絵（左の並び）。読むだけ。**決まった大きさ（1280×720）で組み、変形（`transform: scale()`）で縮める**（TL-6a の B1）。
 * 位置と文字に倍率を掛ける形だと、Chromium が、とても小さい字（倍率 0.13 で 3.7 px）の箇条書きの点（`::marker`）を、
 * 字と違う位置・大きさで描いた（Firefox は正しい）。縮めた絵は押さず、エディターも置かないので、変形でも困らない
 * （直す1枚は、エディターの位置の計算のため、変形にしない。上の注）。組み方は、見せる画面の `SlidePicture` の
 * 1280 の幅と同じ（present.test.tsx）。
 */
export function SlideThumb({
  doc,
  slide,
  artifactId,
  width,
}: {
  doc: Y.Doc
  slide: Pick<SlideView, 'id' | 'layout'>
  artifactId: string
  width: number
}) {
  const scale = width / SLIDE_WIDTH
  return (
    <div
      aria-hidden="true"
      className="slide-paper slide-thumb relative overflow-hidden"
      style={{ width: SLIDE_WIDTH * scale, height: SLIDE_HEIGHT * scale }}
    >
      <div
        className="slide-thumb-sheet absolute top-0 left-0"
        style={{ ...typeset(1), transform: `scale(${scale})`, transformOrigin: '0 0' }}
      >
        {slotsWithFit(doc, slide).map(({ place, nodes, fit }) => (
          <div
            key={place.slot}
            className="slide-box slide-static absolute overflow-hidden"
            style={boxStyle(place, fit, 1)}
          >
            {SLOT_KIND[place.slot] === 'image' ? <SlideImage artifactId={artifactId} nodes={nodes} /> : blocks(nodes)}
          </div>
        ))}
      </div>
    </div>
  )
}

export interface StageProps {
  doc: Y.Doc
  awareness: Awareness
  artifactId: string
  slide: SlideView
  scale: number
  canType: boolean
  room: GateTarget | null
  /** 最後に焦点のあった欄（日本語入力の守りを掛ける欄）。 */
  guardedSlot: string | null
  onFocusSlot(slot: SlotName, editor: DocEditor): void
  onChange(): void
  onEscape(): void
  /** Alt+F10: 道具の帯へ。 */
  onToolbar(): void
  onEditor?(slot: SlotName, editor: DocEditor | null): void
  /** 日本語入力の後に戻した自分の字（SlotEditor の onReverted）。 */
  onReverted?(text: string): void
  /** 描き直しの合図（中身が変わるたびに進む）。 */
  tick: number
  children?: ReactNode
}

/** 直す1枚（中央）。欄ごとにエディター（画像の欄は画像の欄）。 */
export function SlideStage(props: StageProps) {
  const { doc, awareness, artifactId, slide, scale, canType, room, guardedSlot } = props
  const slots = slotsWithFit(doc, slide)
  return (
    <div
      className="slide-paper slide-stage relative"
      style={typeset(scale)}
      data-testid="slide-stage"
      data-slide={slide.id}
    >
      {slots.map(({ place, nodes, fit }) => {
        const kind = SLOT_KIND[place.slot]
        const label = t('slides.slot.label', { n: slide.number, slot: slotName(place.slot) })
        return (
          <div
            key={`${slide.id}:${place.slot}`}
            className={cn('slide-box absolute', fit.overflow && 'slide-box-overflow')}
            style={boxStyle(place, fit, scale)}
            data-overflow={fit.overflow ? '' : undefined}
          >
            {kind === 'image' ? (
              <ImageSlot
                doc={doc}
                artifactId={artifactId}
                slideId={slide.id}
                nodes={nodes as DocNode[]}
                canType={canType}
                label={label}
              />
            ) : (
              <SlotEditor
                doc={doc}
                awareness={awareness}
                slideId={slide.id}
                slot={place.slot}
                kind={kind}
                canType={canType}
                label={label}
                placeholder={t(`slides.placeholder.${place.slot as 'title' | 'subtitle' | 'body' | 'body2'}`)}
                room={room}
                guarded={guardedSlot === `${slide.id}:${place.slot}`}
                onFocusEditor={(editor) => props.onFocusSlot(place.slot, editor)}
                onChange={props.onChange}
                onEscape={props.onEscape}
                onToolbar={props.onToolbar}
                onEditor={(editor) => props.onEditor?.(place.slot, editor)}
                onReverted={(text) => props.onReverted?.(text)}
              />
            )}
          </div>
        )
      })}
      {props.children}
    </div>
  )
}
