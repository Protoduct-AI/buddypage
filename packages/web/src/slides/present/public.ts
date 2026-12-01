// 公開リンクの答え（`GET /s/:token` の `content.type === 'slides'`）を、見せる画面の並びにする（TL-5）。
// 答えは、サーバーが選んだ「生きたスライドの、型が見せている欄だけ」（v07 の L4）。形の合わない項目は描かない。
import type { DocNode } from '@app/editor'
import type { PictureSlide } from './picture'

export function publicSlides(raw: unknown): PictureSlide[] {
  if (!Array.isArray(raw)) return []
  const out: PictureSlide[] = []
  for (const [i, s] of raw.entries()) {
    if (typeof s !== 'object' || s === null) continue
    const { layout, slots } = s as { layout?: unknown; slots?: unknown }
    if (typeof layout !== 'string' || !Array.isArray(slots)) continue
    const map = new Map<string, readonly DocNode[]>()
    for (const slot of slots) {
      const { name, nodes } = (slot ?? {}) as { name?: unknown; nodes?: unknown }
      if (typeof name === 'string' && Array.isArray(nodes)) map.set(name, nodes as DocNode[])
    }
    out.push({ key: `s${i}`, layout, slots: map })
  }
  return out
}
