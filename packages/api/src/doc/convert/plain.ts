// 段1の素の文字 → エディターの形の節（SPEC v05 3章「形を変える決まり」の 3）。
//
//   - 改行ごとに段落にする。CRLF は LF として扱う。
//   - 改行（LF）とタブ以外の制御文字（C0・DEL・C1。ひとりの CR も）は捨てる。
//   - 空の文書は、空の段落1つ。空の行は、空の段落。
//   - 段落には、新しい ID を付ける（`@app/editor` と同じ作り方）。
// 逆向き（`nodesToPlainText`）は、段落の文字を改行でつなぐ。変えた結果をこれで戻すと、捨てた制御文字を除いて、
// 元の文字と同じになる（テストで確かめる）。公開リンクの `text` も、これで作る。
//
// 部屋の読み込み（room.ts の onLoad）、版から始めるとき、古い形の版を戻すとき、公開リンク、読む口が、どれもここを通る
// （同じ変換を1か所で）。

import { type DocNode, assignIds, textOf } from '@app/editor'

/** 捨てる制御文字: 改行（LF）とタブ以外の C0、DEL、C1。 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を捨てるのが目的
const DROPPED = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

/** CRLF を LF にし、改行とタブ以外の制御文字を捨てる。 */
export function cleanPlainText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(DROPPED, '')
}

/** 素の文字を、段落の並びにする（ID つき）。空でも、段落を1つ返す。 */
export function plainTextToNodes(text: string): DocNode[] {
  const lines = cleanPlainText(text).split('\n')
  return assignIds(
    lines.map(
      (line): DocNode =>
        line === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text: line }] },
    ),
  )
}

/**
 * 節の並びの見える文字。いちばん上の階のブロックを改行でつなぐ（リスト・表・引用の中は、子のブロックを改行でつなぐ）。
 * 素の文字から変えた段落の並びなら、元の文字（`cleanPlainText` の後）に戻る。
 */
export function nodesToPlainText(nodes: readonly DocNode[]): string {
  return nodes.map(blockText).join('\n')
}

const INLINE_PARENTS = new Set(['paragraph', 'heading', 'codeBlock'])

function blockText(node: DocNode): string {
  if (INLINE_PARENTS.has(node.type) || node.type === 'text' || node.type === 'hardBreak') return textOf(node)
  // 画像のキャプション（TE-1）は見える文字。無ければ、今までどおり空の行。並びは、キャプションのある画像の分だけ。
  if (node.type === 'image') return typeof node.attrs?.caption === 'string' ? node.attrs.caption : ''
  if (node.type === 'gallery')
    return (node.content ?? [])
      .map(blockText)
      .filter((t) => t !== '')
      .join('\n')
  return (node.content ?? []).map(blockText).join('\n')
}
