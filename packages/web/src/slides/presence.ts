// 「どのスライドにいるか」（TL-4）。自分の居るスライドの ID を、カーソルと同じ awareness の `slide` に書く。
// 相手の `slide` は、ほかの利用者が送ったもの（信じない）: スライドの ID の形のものだけを読む。名前は、部屋が入れた
// `user.name` だけ（doc/presence.ts の readPeer。部屋は `user` を丸ごと置き換える）。
import { isSlideId } from '@app/slides'
import type { Awareness } from 'y-protocols/awareness'
import { type Peer, readPeer } from '@/doc/presence'

export const SLIDE_FIELD = 'slide'

/** 自分が居るスライドを知らせる（null は、どのスライドにも居ない）。同じ値なら書かない。 */
export function announceSlide(awareness: Awareness, slideId: string | null): void {
  const current = (awareness.getLocalState() as Record<string, unknown> | null)?.[SLIDE_FIELD] ?? null
  if (current === slideId) return
  awareness.setLocalStateField(SLIDE_FIELD, slideId)
}

/** 相手ごとの居るスライド（自分の接続と、同じ人のほかの接続は除く）。スライドの ID → 人の並び（重ならない）。 */
export function peersBySlide(awareness: Awareness, meId: string | null): Map<string, Peer[]> {
  const out = new Map<string, Peer[]>()
  const seen = new Set<string>()
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === awareness.clientID) continue
    const peer = readPeer(clientId, state)
    if (!peer || (meId !== null && peer.userId === meId)) continue
    const slide = (state as Record<string, unknown>)[SLIDE_FIELD]
    if (!isSlideId(slide)) continue
    const key = `${slide}:${peer.userId}`
    if (seen.has(key)) continue
    seen.add(key)
    const list = out.get(slide) ?? []
    list.push(peer)
    out.set(slide, list)
  }
  return out
}
