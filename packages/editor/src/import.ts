// 取り込み（T2b-11）: 動かない文書（DOMParser で作った HTML の文書）の中身を、文書の決まりの JSON にする。
// "@app/editor/import" から読み込む（画面だけ。DOM が要る）。画面は Tiptap を読み込まないので、ここに置く。
//
// - 読み方は、貼り付けと同じ: 文書の決まり（schema.ts）の HTML の読み方で読み、**貼り付けと同じ検査**（cleanPasted）を
//   通す。知らない部品は読まれない（中の文字だけが残る）。危ないリンク（isSafeUrl に合わない）は、リンクの書式が付かない。
// - 渡す要素は、**動かない文書**のもの（呼ぶ側が `new DOMParser().parseFromString(…, 'text/html')` で作る）。本体の
//   ページの文書に入れない（`<img onerror>` などが動かないように。SPEC v08 2a 章 X14）。ここも、渡された要素を読むだけ。
// - 最後に、決まり（validate.ts）に合わない、いちばん上の階のブロックを落とす（入れ子が深すぎる、など）。
import { DOMParser as PMDOMParser } from '@tiptap/pm/model'
import { canonical, pmSchema, stripIds } from './model'
import { cleanPasted } from './schema'
import type { DocNode } from './types'
import { validateNodes } from './validate'

export interface HtmlRead {
  /** いちばん上の階のブロック（ID なし。部屋が付ける）。 */
  nodes: DocNode[]
  /** 決まりに合わず落とした、いちばん上の階のブロックの数。 */
  droppedBlocks: number
}

/** 動かない文書の要素（ふつうは body）を、文書の決まりの JSON にする。 */
export function readHtml(root: Node): HtmlRead {
  const schema = pmSchema()
  const parsed = PMDOMParser.fromSchema(schema).parse(root)
  const doc = schema.topNodeType.create(null, cleanPasted(parsed.content))
  const all = stripIds((doc.toJSON() as { content?: DocNode[] }).content ?? [])
  const nodes: DocNode[] = []
  let droppedBlocks = 0
  for (const n of all) {
    let one: DocNode
    try {
      one = canonical([n])[0] as DocNode
    } catch {
      droppedBlocks++
      continue
    }
    if (validateNodes([one]).length > 0) droppedBlocks++
    else nodes.push(one)
  }
  return { nodes, droppedBlocks }
}
