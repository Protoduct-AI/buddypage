// 複製したばかりの文書を、今の中身だけから始める更新（T2b-17。SPEC v08 2f 章 F14「複製は中身から始まるので、軽くなる」）。
// ボードの `boardFreshStartUpdate`・スライド・ページ・シートと同じ考え: 版の写しをそのまま当てると、消した字の跡・書式の
// 付け外し・同じ段落への交互の打鍵で増えた構造の数を写しも引き継ぐ（TC-2 の報告の4章: 読み直しても減らない）。
// ここでは、生きたタブ（一覧の順・同じ ID・同じ題）と、その本文の今の節（属性・書式・ブロックの ID も同じ）だけを、
// 新しい文書に書き直す。消したタブの本文の根は引き継がない。
//
// 書き直しは Yjs の `clone()`（節の今の中身を、新しい項目として作る。文字は書式ごとの並びで写る）で、エディターの決まりを
// 通さない（中身は版のとおりで、足しも引きもしない）。部屋は、できた更新を部屋の更新として、いつもの検査で入れる。
// エディターの形でない（段1の素の文字）・タブが無い・読めないときは null（呼ぶ側は版の写しをそのまま当てる）。
import { listTabs, tabBody, tabsArray } from '@app/editor'
import * as Y from 'yjs'
import { docForm } from '../read/form'

export function docFreshStartUpdate(bytes: Uint8Array): Uint8Array | null {
  const version = new Y.Doc()
  const fresh = new Y.Doc()
  try {
    try {
      Y.applyUpdate(version, bytes)
    } catch {
      return null
    }
    if (docForm(version) !== 'editor') return null
    const tabs = listTabs(version)
    if (tabs.length === 0) return null
    fresh.transact(() => {
      for (const tab of tabs) {
        const entry = new Y.Map<unknown>()
        entry.set('id', tab.id)
        entry.set('title', tab.title)
        tabsArray(fresh).push([entry])
        const kids = tabBody(version, tab.id)
          .toArray()
          .map((child) => (child as Y.XmlElement | Y.XmlText).clone())
        if (kids.length > 0) tabBody(fresh, tab.id).insert(0, kids)
      }
    })
    return Y.encodeStateAsUpdate(fresh)
  } finally {
    version.destroy()
    fresh.destroy()
  }
}
