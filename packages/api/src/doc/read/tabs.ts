// 文書の中身を、タブごとの節の並び（素の JSON）として読む（T2a-2）。部屋の読む口、公開リンク、版の復元が使う。
//
// どちらの形も同じ答えの形にする:
//   editor  タブの一覧の順に、各タブの本文のブロック（保存してあるとおり。ID つき）。
//   plain   段1の素の文字を、部屋が変えるときと同じ変換（doc/convert/plain.ts）で段落にした、タブ1つ。
//           ID は読むたびに新しい（読むだけの答え。変えた後の文書の ID とは別）。
// 読めないブロック（深すぎる入れ子など）は飛ばして、数を返す（読む側が知らせられるように）。

import { type DocNode, docModel, listTabs, tabBody } from '@app/editor'
import * as Y from 'yjs'
import { plainTextToNodes } from '../convert/plain'
import { type DocForm, docForm, legacyText } from './form'

export interface TabContent {
  id: string
  title: string
  nodes: DocNode[]
}

export interface DocContent {
  form: DocForm
  tabs: TabContent[]
  /** 読めずに飛ばしたブロックの数。 */
  skipped: number
}

/** 段1の文書を読むときのタブの ID（読むだけの答えの中だけで使う）。 */
export const LEGACY_TAB_ID = 'legacy'

export function readDocContent(doc: Y.Doc): DocContent {
  const form = docForm(doc)
  if (form === 'plain')
    return { form, tabs: [{ id: LEGACY_TAB_ID, title: '', nodes: plainTextToNodes(legacyText(doc)) }], skipped: 0 }
  let skipped = 0
  const tabs: TabContent[] = []
  for (const tab of listTabs(doc)) {
    const nodes: DocNode[] = []
    let children: unknown[]
    try {
      children = tabBody(doc, tab.id).toArray()
    } catch {
      // 同じ名前の根が、別の型で作られていた（部屋の検査が入れない形）。
      skipped++
      continue
    }
    for (const child of children) {
      if (!(child instanceof Y.XmlElement)) {
        skipped++
        continue
      }
      try {
        nodes.push(docModel.toNode(child))
      } catch {
        skipped++
      }
    }
    tabs.push({ id: tab.id, title: tab.title, nodes })
  }
  return { form, tabs, skipped }
}
