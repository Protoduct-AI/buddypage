// 部屋の文書から、見せる画面の並びを作る（TL-5）。生きたスライドを並びの順に、型が見せている欄だけ（公開リンクの答えと
// 同じ選び方。v07 の L4。隠れた欄の中身は、見せる画面でも描かない）。HTML のスライドは、ソースをそのまま渡す（TG-5）。
import { isHtmlLayout, readAllSlides, readSlideHtml, readSlotNodes, slotsOf } from '@app/slides'
import type * as Y from 'yjs'
import { attachmentUrl } from '@/doc/images'
import type { ImageSource, PictureSlide } from './picture'

export function liveSlides(doc: Y.Doc): PictureSlide[] {
  return readAllSlides(doc).map((s) =>
    isHtmlLayout(s.layout)
      ? { key: s.id, layout: s.layout, slots: new Map(), html: readSlideHtml(doc, s.id) }
      : {
          key: s.id,
          layout: s.layout,
          slots: new Map(slotsOf(s.layout).map((name) => [name, readSlotNodes(doc, s.id, name)])),
        },
  )
}

/** ログインの人の画像の道（そのデッキの添付だけ）。 */
export const liveImages =
  (artifactId: string): ImageSource =>
  (attachment) =>
    attachmentUrl(artifactId, attachment)
