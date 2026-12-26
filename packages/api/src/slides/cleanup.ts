// スライドの部屋の片づけ（TL-2。SPEC v07 5.5 の L1・L4、v06 3a 章 R16）。部屋だけがする（画面は片づけない）。
//
// 片づけるもの（どれも、見える中身を変えない）:
//   1. 消したスライド（`:x` あり）に残った `:o`・`:l`（消すのと同時に動かした・型を替えた人の書き込み。`orphanKeys`）。
//   2. 消したスライドの欄に残った中身（消すのと同時に打った人の文。`orphanSlots`。L4「消したスライドの中身を外へ出さない」）。
//   3. 同じキーの生きた項目が2つ以上（同時に同じスライドを動かした、など）。並びで後ろ（勝つ方）を残し、古い方を消す。
//      テーマ（`deck`）の重なりも同じ（TG-2）。
//   4. 消したスライドの HTML のソース（`html:<ID>`。TG-2）。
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

import { DECK_KEY, deckKv, htmlRootName, slideKey, slotRootName, TAB_SLOTS } from '@app/slides'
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
    // 利用者の並びは、最初の1つの時に作る（長さ 2 以上の項目の残りを取りこぼさない。TG-2 で直した）。
    let list = byClient.get(id.client)
    if (!list) {
      list = []
      byClient.set(id.client, list)
    }
    for (let i = 0; i < len; i++) list.push(id.clock + i)
  }
  const deck = doc.share.has(DECK_KEY) ? deckKv(doc) : null
  for (const k of deck ? [deck] : []) {
    for (const key of k.duplicateKeys()) {
      const winner = k.winnerId(key)
      for (const id of k.liveIds(key))
        if (!(winner && id.client === winner.client && id.clock === winner.clock)) add(id)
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
    // 1. 消したスライドの `:o`・`:l`・`:s`（勝つ方も負ける方も全部）。
    for (const f of ['o', 'l', 's'] as const) for (const id of kv.liveIds(slideKey(slideId, f))) add(id)
    // 2. 消したスライドの欄とノートの中身。
    for (const slot of TAB_SLOTS) {
      const name = slotRootName(slideId, slot)
      if (!doc.share.has(name)) continue
      // 届いただけの根は、型がまだ決まっていない。欄は断片として読む（文書の本文の根と同じ。中身は変えない）。
      const root = doc.getXmlFragment(name)
      for (let n = root._start; n !== null; n = n.right) if (!n.deleted) add(n.id, n.length)
    }
    // 4. 消したスライドの HTML のソース（同時に打っていた人の文字。TG-2）。
    const html = htmlRootName(slideId)
    if (doc.share.has(html)) {
      let root: ReturnType<Y.Doc['getText']> | null = null
      try {
        root = doc.getText(html)
      } catch {
        root = null
      }
      if (root) for (let n = root._start; n !== null; n = n.right) if (!n.deleted) add(n.id, n.length)
    }
  }
  return byClient.size === 0 ? null : deleteSetUpdate(byClient)
}

/** 片づけるものがあるか（テストと点検用）。 */
export function needsCleanup(doc: Y.Doc, slideIds: Iterable<string>): boolean {
  return slidesCleanupUpdate(doc, slideIds) !== null
}
