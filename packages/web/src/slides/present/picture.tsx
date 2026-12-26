// 見せる画面と公開リンクの、1枚の絵（TL-5）。直す画面（canvas.tsx）と**同じ組み方**で描く: 位置・大きさ・文字の段は
// `@app/slides` の型の表（LAYOUTS）と、はみ出しの見積もり（fitPlace）、箱の形と組み方の変数は canvas.tsx の `boxStyle`・
// `typeset`、欄の中は render.tsx の `blocks`、見た目は slides.css（`.slide-static`）。読むだけで、エディターは置かない。
//
// 中身は、部屋の文書から読んだもの（閲覧・見せる画面）でも、公開リンクの答え（サーバーが選んだ、型が見せている欄だけ。
// v07 の L4）でも、同じ形（`PictureSlide`）にしてから渡す。
// - 型が見せない欄の名前が来ても描かない（型の表にある欄だけ）。知らない型は描かない（白い紙だけ）。
// - **題・副題は、段落がいくつあっても1行に描く**（段落の間を空白でつなぐ。TL-4 の申し送り: 同時の編集で題が2段落に
//   なることがあり、部屋は数を見ない）。見積もりも、つないだ後の中身で行う。
// - 画像の道は、渡された関数が作る（ログインの道か、公開リンクの道）。作れない・読めないときは、代替の文字。
import type { DocNode } from '@app/editor'
import { fitPlace, isLayoutName, LAYOUTS, type LayoutName, SLIDE_WIDTH, SLOT_KIND, type SlotName } from '@app/slides'
import { slideHtmlTitle } from '@app/shared'
import { useState } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { boxStyle, typeset } from '../canvas'
import { blocks, imageOf, type LiveLinks } from '../render'

/** 1枚の中身（並びの順に並べる）。 */
export interface PictureSlide {
  /** 並びの中の鍵（部屋の中身ならスライドの ID。公開リンクは番号）。 */
  key: string
  layout: LayoutName | string
  /** 欄の名前 → 中身。 */
  slots: ReadonlyMap<SlotName | string, readonly DocNode[]>
  /** HTML のスライドのソース（TG-5。あれば、欄は使わず、枠で描く。html/view.tsx）。 */
  html?: string
}

export type ImageSource = (attachment: string) => string | null

/** 題・副題の中身を、1つの段落にする（段落の間は空白。1つなら、そのまま）。 */
export function oneLine(nodes: readonly DocNode[]): readonly DocNode[] {
  const paras = nodes.filter((n) => n.type === 'paragraph')
  if (nodes.length <= 1 && paras.length === nodes.length) return nodes
  const content: DocNode[] = []
  for (const p of nodes) {
    const inner = p.type === 'paragraph' ? (p.content ?? []) : textNodes(p)
    if (inner.length === 0) continue
    if (content.length > 0) content.push({ type: 'text', text: ' ' })
    content.push(...inner)
  }
  return [{ type: 'paragraph', content }]
}

function textNodes(n: DocNode): DocNode[] {
  if (n.type === 'text') return [n]
  return (n.content ?? []).flatMap(textNodes)
}

/** 型が見せる欄ごとの、描く中身と見積もり。 */
export function pictureSlots(slide: PictureSlide) {
  if (!isLayoutName(slide.layout)) return []
  return LAYOUTS[slide.layout].slots.map((place) => {
    const raw = slide.slots.get(place.slot) ?? []
    const nodes = SLOT_KIND[place.slot] === 'line' ? oneLine(raw) : raw
    return { place, nodes, fit: fitPlace(place, nodes) }
  })
}

/** 1枚の絵（読むだけ。読み上げからは隠す）。`width` は描く幅（px）。 */
export function SlidePicture({
  slide,
  width,
  imageSrc,
  className,
  links,
}: {
  slide: PictureSlide
  width: number
  imageSrc: ImageSource
  className?: string
  /** 渡すと、http・https のリンクを押せる（TL-6a の Q10）。渡さなければ、押せない文字。 */
  links?: LiveLinks
}) {
  const scale = width / SLIDE_WIDTH
  return (
    <div
      // 絵は読み上げから隠す（名前は、押す所と、見せる画面の知らせが持つ）。
      aria-hidden="true"
      className={cn('slide-paper slide-picture relative overflow-hidden', className)}
      style={typeset(scale)}
      data-testid="slide-picture"
      data-layout={slide.layout}
    >
      {pictureSlots(slide).map(({ place, nodes, fit }) => (
        <div
          key={place.slot}
          className="slide-box slide-static absolute overflow-hidden"
          style={boxStyle(place, fit, scale)}
          data-slot={place.slot}
        >
          {SLOT_KIND[place.slot] === 'image' ? (
            <PictureImage nodes={nodes} imageSrc={imageSrc} />
          ) : (
            blocks(nodes, links)
          )}
        </div>
      ))}
    </div>
  )
}

function PictureImage({ nodes, imageSrc }: { nodes: readonly DocNode[]; imageSrc: ImageSource }) {
  const img = imageOf(nodes)
  const [broken, setBroken] = useState<string | null>(null)
  const src = img ? imageSrc(img.attachment) : null
  if (!img) return null
  if (!src || broken === src) {
    return (
      <p className="slide-image-alt" data-slot="slide-image-alt">
        {t('public.image', { alt: img.alt.trim() ? img.alt : t('public.imageNoAlt') })}
      </p>
    )
  }
  return (
    <img
      src={src}
      alt={img.alt}
      className="slide-image"
      draggable={false}
      decoding="async"
      referrerPolicy="no-referrer"
      data-attachment={img.attachment.toLowerCase()}
      onError={() => setBroken(src)}
    />
  )
}

/** 読み上げ用の、1枚の短い名前（「3 枚め: 題」）。 */
export function pictureLabel(slide: PictureSlide, n: number): string {
  const title =
    slide.html !== undefined ? slideHtmlTitle(slide.html) : (slide.slots.get('title') ?? []).map(plain).join(' ').trim()
  return t('slides.present.slideLabel', { n, title: title || t('slides.rail.untitled') })
}

function plain(n: DocNode): string {
  if (typeof n.text === 'string') return n.text
  return (n.content ?? []).map(plain).join('')
}
