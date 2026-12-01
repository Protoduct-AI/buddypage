// エディターの形を作る・入れ替える Yjs の更新（T2a-2）。部屋はできた更新を、人の更新と同じ道
// （確かめる → 保存する → 当てる → 配る）で入れる。部屋の文書は直接書き換えない。
//
//   editorStartUpdate      今の文書（段1の素の文字か、空）を、エディターの形にする更新。素の文字は消し、タブを1つ作り、
//                          節を入れる。「形を変える」と「新しい文書の最初の形」の両方がこれ。
//   replaceContentUpdate   エディターの形の文書の、最初のタブの本文を、節の並びで入れ替える更新（古い形の版を戻すとき）。
//
// どちらも、今の文書を写した下書き（別の Y.Doc）の上で編集して、差分だけを取り出す。下書きの作り直しは文書の大きさに
// 比例するが、使うのは、読み込みのときの1回と、版を戻すときだけ。
// できた更新の大きさと、当てた後の構造の数も返す（上限を越えるなら、部屋は変えずに読むだけで開く。決まりの 4）。

import { type DocNode, addTab, docModel, listTabs, newTabId, tabBody } from '@app/editor'
import { DOC_TEXT_FIELD } from '@app/shared'
import * as Y from 'yjs'
import { countStructs } from '../../room/structs'

export interface BuiltUpdate {
  /** 部屋に入れる更新。 */
  update: Uint8Array
  /** 当てた後の文書の構造の数（部屋の上限と比べる）。 */
  structs: number
  /** 当てた後の文書を、まとめて保存したときの大きさ（部屋の文書の上限と比べる）。 */
  storedBytes: number
}

function draftOf(current: Y.Doc): Y.Doc {
  const draft = new Y.Doc({ gc: current.gc })
  Y.applyUpdate(draft, Y.encodeStateAsUpdate(current))
  return draft
}

function finish(draft: Y.Doc, before: Uint8Array): BuiltUpdate {
  const update = Y.encodeStateAsUpdate(draft, before)
  return { update, structs: countStructs(draft), storedBytes: Y.encodeStateAsUpdate(draft).byteLength }
}

/**
 * 今の文書を、エディターの形にする更新。段1の素の文字があれば消す（消した字は Yjs の消した印だけが残る）。
 * タブを1つ作り（題は空。文書の題は D1 が正）、その本文に `nodes` を入れる。
 * すでにタブがある文書には使わない（呼ぶ側が形を見てから呼ぶ。二重に変えないため）。
 */
export function editorStartUpdate(current: Y.Doc, nodes: readonly DocNode[]): BuiltUpdate {
  const draft = draftOf(current)
  try {
    if (listTabs(draft).length > 0) throw new Error('convert: the document already has tabs')
    const before = Y.encodeStateVector(draft)
    draft.transact(() => {
      if (draft.share.has(DOC_TEXT_FIELD)) {
        const legacy = draft.getText(DOC_TEXT_FIELD)
        if (legacy.length > 0) legacy.delete(0, legacy.length)
      }
      const tabId = newTabId()
      addTab(draft, '', tabId)
      docModel.insert(tabBody(draft, tabId), 0, [...nodes])
    })
    return finish(draft, before)
  } finally {
    draft.destroy()
  }
}

/**
 * エディターの形の文書の、最初のタブの本文を、`nodes` に入れ替える更新。今のブロックを全部消し、`nodes` を入れる。
 * 入れ替えるものが無い（タブが無い）ときは例外。
 */
export function replaceContentUpdate(current: Y.Doc, nodes: readonly DocNode[]): BuiltUpdate {
  const draft = draftOf(current)
  try {
    const [tab] = listTabs(draft)
    if (!tab) throw new Error('convert: the document has no tab')
    const before = Y.encodeStateVector(draft)
    draft.transact(() => {
      const root = tabBody(draft, tab.id)
      if (root.length > 0) root.delete(0, root.length)
      docModel.insert(root, 0, [...nodes])
    })
    return finish(draft, before)
  } finally {
    draft.destroy()
  }
}
