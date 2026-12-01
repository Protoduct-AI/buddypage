// 文書の Yjs が、どちらの形かを見分ける（T2a-2）。
//
//   plain   段1の素の文字（根 `DOC_TEXT_FIELD` の Y.Text）。決まりの版 1。
//   editor  エディターの形（根 `tabs` の一覧に、タブが1つ以上ある）。決まりの版 2。
//
// **見分けは中身で行う**（版の行の `content_format` の文字には頼らない）。段1の部屋の検査は `body` 以外の根を断るので、
// 段1の文書に `tabs` は無い。エディターの形の部屋は、人に `tabs` を書かせない（部屋だけが作る。消させない）。
// だから「タブがある」が、そのまま「変えた」の印になる。変える更新（タブを作る）と、その印は、部屋の1つの取引で
// 入るので、途中で落ちても「変えたのに印が無い」「印があるのに変えていない」は起きない（形を変える決まりの 2）。

import { DOC_RULES, DOC_TEXT_FIELD, type DocRulesVersion } from '@app/shared'
import * as Y from 'yjs'

export type DocForm = 'plain' | 'editor'

/** タブの一覧の根の名前（`@app/editor` の tabs.ts と同じ）。 */
export const TABS_ROOT = 'tabs'
/** タブの本文の根の名前の頭（`@app/editor` の tabs.ts と同じ）。 */
export const BODY_ROOT_PREFIX = 'body:'

/** 文書の形。**文書に根を作らない**（読むだけ）。 */
export function docForm(doc: Y.Doc): DocForm {
  const tabs = doc.share.get(TABS_ROOT)
  if (!tabs) return 'plain'
  // 根は、更新を当てると「型の決まっていない根」として作られる。長さは、どの型でも同じ欄で持つ。
  return (tabs as unknown as { _length: number })._length > 0 ? 'editor' : 'plain'
}

export function rulesVersionOf(form: DocForm): DocRulesVersion {
  return form === 'editor' ? DOC_RULES.editor : DOC_RULES.plainText
}

/** 段1の素の文字（無ければ空）。**文書に根を作らない。** */
export function legacyText(doc: Y.Doc): string {
  if (!doc.share.has(DOC_TEXT_FIELD)) return ''
  return doc.getText(DOC_TEXT_FIELD).toString()
}

/** 版の写し（Yjs の状態）を読んで、形を見分ける。読めなければ例外。 */
export function withVersionDoc<T>(bytes: Uint8Array, read: (doc: Y.Doc, form: DocForm) => T): T {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, bytes)
    return read(doc, docForm(doc))
  } finally {
    doc.destroy()
  }
}
