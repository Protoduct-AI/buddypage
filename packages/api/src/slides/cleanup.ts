// スライドの部屋の片づけ（TL-2。SPEC v07 5.5 の L1・L4、v06 3a 章 R16）。部屋だけがする（画面は片づけない）。
//
// 片づけるもの（どれも、見える中身を変えない）:
//   1. 消したスライド（`:x` あり）に残った `:o`・`:l`（消すのと同時に動かした・型を替えた人の書き込み。`orphanKeys`）。
//   2. 消したスライドの欄に残った中身（消すのと同時に打った人の文。`orphanSlots`。L4「消したスライドの中身を外へ出さない」）。
//   3. 同じキーの生きた項目が2つ以上（同時に同じスライドを動かした、など）。並びで後ろ（勝つ方）を残し、古い方を消す。
// 作るのは**消す印だけの更新**（新しい項目を作らないので、クライアント番号は要らない。`@app/ykv` の `deleteSetUpdate`）。
// 欄は、根の直下の項目を消す（子は Yjs が一緒に消す）。
//
// **いつ片づけるか**（TL-2 で決めた案。報告の「決めたこと」）: 更新を当てた直後に、その更新が触ったスライドだけ（マップの
// キーか、欄の中の項目があるスライド）を見る。理由:
//   - 消した人の取り消しを妨げない: `:x` は人の更新に消させない（check.ts）ので、取り消しで同じスライドを生き返らせる道は
//     もともと無い。取り消しは、画面が手元に持っている中身から「同じ型・同じ中身のスライドを同じ所へ足す」形になる（TL-4 への
//     申し送り）。片づけは部屋の文書だけを変え、画面が手元に持っている中身には触らないので、取り消しの材料を消さない。
//   - 同時に打っていた人を妨げない: その人の更新は断らない（受けて、見えないまま置く）。片づけた後に届いた続きの文字も、
//     同じように受けて、その更新の後に片づける。接続は止まらない。
//   - 版の写しに、消したスライドの中身が残らない（片づけが版を写すより先に入る）。
// 打ち消し（保留の確かめで、決まりに合わなかった項目を消す更新）がある回は、片づけを作らない（同じ状態から2つを作ると、
// 片方の前提が崩れる。ボードの T3a-2b レビュー3回目と同じ）。打ち消しの入れ子の更新の後で、片づける。

import { SLOT_NAMES, slideKey, slotRootName } from '@app/slides'
import { deleteSetUpdate } from '@app/ykv'
import type * as Y from 'yjs'
import { existingSlidesKv } from './check'

/**
 * 片づけの更新（消す印だけ）。`slideIds` は、見るスライド（触ったスライド）。重なりは全部のキーで見る（数は少ない）。
 * 片づけるものが無ければ null。`doc` は読むだけ。
 */
export function slidesCleanupUpdate(doc: Y.Doc, slideIds: Iterable<string>): Uint8Array | null {
  const kv = existingSlidesKv(doc)
  const byClient = new Map<number, number[]>()
  const add = (id: Y.ID, len = 1) => {
    const list = byClient.get(id.client)
    for (let i = 0; i < len; i++) {
      if (list) list.push(id.clock + i)
      else byClient.set(id.client, [id.clock + i])
    }
  }
  if (kv) {
    // 3. 重なりの古い方。
    for (const key of kv.duplicateKeys()) {
      const winner = kv.winnerId(key)
      for (const id of kv.liveIds(key)) {
        if (winner && id.client === winner.client && id.clock === winner.clock) continue
        add(id)
      }
    }
  }
  for (const slideId of new Set(slideIds)) {
    if (!kv?.has(slideKey(slideId, 'x'))) continue
    // 1. 消したスライドの `:o`・`:l`（勝つ方も負ける方も全部）。
    for (const f of ['o', 'l'] as const) for (const id of kv.liveIds(slideKey(slideId, f))) add(id)
    // 2. 消したスライドの欄の中身。
    for (const slot of SLOT_NAMES) {
      const name = slotRootName(slideId, slot)
      if (!doc.share.has(name)) continue
      // 届いただけの根は、型がまだ決まっていない。欄は断片として読む（文書の本文の根と同じ。中身は変えない）。
      const root = doc.getXmlFragment(name)
      for (let n = root._start; n !== null; n = n.right) if (!n.deleted) add(n.id, n.length)
    }
  }
  return byClient.size === 0 ? null : deleteSetUpdate(byClient)
}

/** 片づけるものがあるか（テストと点検用）。 */
export function needsCleanup(doc: Y.Doc, slideIds: Iterable<string>): boolean {
  return slidesCleanupUpdate(doc, slideIds) !== null
}
