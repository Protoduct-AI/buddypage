// ボードの当て直し（「軽くする」TC-2。lib/rebase.ts の種類ごとの所）。単位は**要素**（v07 6.5「ボードは要素」）。
//   - キーは要素の ID（`@app/board` の配列 `elements` の項目のキー）。
//   - 手元の今の値（消した印も）を、新しい世代の文書に書く。新しい文書の値と同じなら書かない。
//   - 新しい文書に無い要素の「消した印」は書かない（軽くした時に、消した要素は持ってこない。印だけを足すと構造が増える）。
import { boardKv, ELEMENTS_KEY } from '@app/board'
import type * as Y from 'yjs'
import { changedItems, entryKeys, parentOf, type RebaseAdapter, rootName, sameValue } from '@/lib/rebase'

export const boardRebase: RebaseAdapter = {
  touched(tr) {
    const out = new Set<string>()
    const { added, deleted } = changedItems(tr)
    for (const item of [...added, ...deleted]) {
      if (rootName(tr.doc, parentOf(item)) !== ELEMENTS_KEY) continue
      for (const key of entryKeys(item)) out.add(key)
    }
    return out
  },
  apply(from: Y.Doc, to: Y.Doc, keys, origin) {
    const fromKv = boardKv(from)
    const toKv = boardKv(to)
    const writes: [string, unknown][] = []
    for (const key of keys) {
      const mine = fromKv.get(key)
      if (mine === undefined) continue
      const theirs = toKv.get(key)
      if (sameValue(mine, theirs)) continue
      if (theirs === undefined && (mine as { isDeleted?: unknown }).isDeleted === true) continue
      writes.push([key, JSON.parse(JSON.stringify(mine)) as unknown])
    }
    if (writes.length > 0) toKv.setMany(writes, origin)
    return { reapplied: writes.length, dropped: 0 }
  },
}
