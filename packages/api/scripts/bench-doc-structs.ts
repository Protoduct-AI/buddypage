// TC-2（SPEC v08 5章の TC-2「文書は対象外。要るかは、文書の数を測って報告」）: 文書（エディターの形。タブごとの Y.XmlFragment
// の段落と文字）を、ふつうの使い方で書き続けたとき、部屋の文書の構造の数（部屋の上限 `LIMITS.docStructs` と同じ数え方の
// `countStructs`）がどう増えるかを測る。数は、書いている間と、保存して読み直した後（部屋の記録から立て直した後）の両方。
//
// 使い方: bun packages/api/scripts/bench-doc-structs.ts
// 一時ファイルは作らない。打鍵は、エディター（y-prosemirror）と同じく、1回の取引で1字（または1回の操作）。

import { LIMITS } from '@app/shared'
import * as Y from 'yjs'
import { countStructs } from '../src/room/structs'

const TAB = 'body:t1'

function newDoc(clientID: number): Y.Doc {
  const d = new Y.Doc()
  d.clientID = clientID
  return d
}

function para(doc: Y.Doc, at?: number): Y.XmlText {
  const frag = doc.getXmlFragment(TAB)
  const p = new Y.XmlElement('paragraph')
  const text = new Y.XmlText()
  p.insert(0, [text])
  doc.transact(() => frag.insert(at ?? frag.length, [p]))
  return text
}

const textAt = (doc: Y.Doc, i: number) => (doc.getXmlFragment(TAB).get(i) as Y.XmlElement).get(0) as Y.XmlText

function reloaded(doc: Y.Doc): number {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  const n = countStructs(copy)
  copy.destroy()
  return n
}

/** 2つの文書を、互いの差分でそろえる（同時に打つ人の、配りのまね）。 */
function exchange(a: Y.Doc, b: Y.Doc) {
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, ua)
  Y.applyUpdate(a, ub)
}

interface Row {
  scene: string
  ops: number
  structs: number
  reloaded: number
  /** 読み直した後の構造 ÷ 操作の数（%）。 */
  share: number
  /** 上限に届くまでの、同じ操作の回数の見積もり（読み直した後の増え方で）。 */
  untilLimit: number
}

function row(scene: string, ops: number, doc: Y.Doc): Row {
  const structs = countStructs(doc)
  const r = reloaded(doc)
  return {
    scene,
    ops,
    structs,
    reloaded: r,
    share: Math.round((r / ops) * 10000) / 100,
    untilLimit: r === 0 ? Number.POSITIVE_INFINITY : Math.round((LIMITS.docStructs / r) * ops),
  }
}

const scenes: (() => Row)[] = [
  () => {
    // 1人が2万字を1字ずつ打つ（200字ごとに段落を変える）。
    const d = newDoc(11)
    let t = para(d)
    for (let i = 0; i < 20_000; i++) {
      if (i > 0 && i % 200 === 0) t = para(d)
      d.transact(() => t.insert(t.length, 'あ'))
    }
    return row('1人が2万字を打つ（200字ごとに段落）', 20_000, d)
  },
  () => {
    // 1人が書いて直す: 50字打って25字消す、を1,000回（同じ段落の終わりで）。
    const d = newDoc(12)
    const t = para(d)
    let ops = 0
    for (let i = 0; i < 1000; i++) {
      for (let k = 0; k < 50; k++, ops++) d.transact(() => t.insert(t.length, 'い'))
      for (let k = 0; k < 25; k++, ops++) d.transact(() => t.delete(t.length - 1, 1))
    }
    return row('1人が50字打って25字消す ×1,000', ops, d)
  },
  () => {
    // 1人が文の途中を何度も直す: 200字の段落の真ん中で、1字消して1字打つ、を1万回。
    const d = newDoc(13)
    const t = para(d)
    d.transact(() => t.insert(0, 'う'.repeat(200)))
    for (let i = 0; i < 10_000; i++) {
      const at = 50 + (i % 100)
      d.transact(() => {
        t.delete(at, 1)
        t.insert(at, 'え')
      })
    }
    return row('段落の途中で1字直す ×1万', 10_000, d)
  },
  () => {
    // 2人が同じ段落に、交互に1字ずつ（毎回そろえる）。
    const a = newDoc(21)
    const b = newDoc(22)
    para(a)
    exchange(a, b)
    for (let i = 0; i < 5000; i++) {
      const d = i % 2 === 0 ? a : b
      const t = textAt(d, 0)
      d.transact(() => t.insert(t.length, i % 2 === 0 ? 'A' : 'B'))
      exchange(a, b)
    }
    return row('2人が同じ段落に交互に1字（いちばん悪い）', 5000, a)
  },
  () => {
    // 2人が別々の段落に、同時に打つ（10字ごとにそろえる）。
    const a = newDoc(31)
    const b = newDoc(32)
    para(a)
    para(a)
    exchange(a, b)
    for (let i = 0; i < 10_000; i++) {
      const d = i % 2 === 0 ? a : b
      const t = textAt(d, i % 2)
      d.transact(() => t.insert(t.length, 'か'))
      if (i % 10 === 9) exchange(a, b)
    }
    return row('2人が別々の段落に同時に打つ（10字ごとにそろえる）', 10_000, a)
  },
  () => {
    // エージェントが、1つの段落（200字）を丸ごと書き換える ×1,000（doc_edit の replace と同じ: 全部消して入れ直す）。
    const d = newDoc(41)
    const t = para(d)
    d.transact(() => t.insert(0, 'き'.repeat(200)))
    for (let i = 0; i < 1000; i++) {
      d.transact(() => {
        t.delete(0, t.length)
        t.insert(0, (i % 2 ? 'く' : 'け').repeat(200))
      })
    }
    return row('エージェントが段落を丸ごと書き換え ×1,000', 1000, d)
  },
  () => {
    // エージェントが、段落を1つ消して新しく入れ直す ×1,000（ブロックの入れ替え）。
    const d = newDoc(42)
    para(d)
    for (let i = 0; i < 1000; i++) {
      d.transact(() => {
        d.getXmlFragment(TAB).delete(0, 1)
        const p = new Y.XmlElement('paragraph')
        const text = new Y.XmlText()
        text.insert(0, 'こ'.repeat(200))
        p.insert(0, [text])
        d.getXmlFragment(TAB).insert(0, [p])
      })
    }
    return row('エージェントが段落を消して入れ直す ×1,000', 1000, d)
  },
  () => {
    // 書式の付け外し: 200字の段落の一部を、太字にして戻す ×5,000。
    const d = newDoc(51)
    const t = para(d)
    d.transact(() => t.insert(0, 'さ'.repeat(200)))
    for (let i = 0; i < 5000; i++) {
      const at = (i * 7) % 180
      d.transact(() => t.format(at, 10, { bold: i % 2 === 0 ? true : null }))
    }
    return row('一部を太字にして戻す ×5,000', 5000, d)
  },
]

for (const s of scenes) {
  const t0 = performance.now()
  const r = s()
  console.log(JSON.stringify({ ...r, ms: Math.round(performance.now() - t0) }))
}
console.log(JSON.stringify({ limit: LIMITS.docStructs }))
