// テストの中の「人」。画面と同じエディター（createDocEditor。Tiptap ＋ y-tiptap ＋ UniqueID）を通して編集する（T2a-3）。
// Yjs を直接いじるのではないので、「エディターが編集のときにノードを作り直して ID が変わる」ような問題が見える。
// DOM は happy-dom（dom.ts）。部屋のテスト（packages/api）が、相対の道で読み込む（テストだけ。本体からは読まない）。
//
// 元にしたもの: 試作B（doc-agent-edit/test/helpers/humans.ts）の Tiptap の分。
import { TextSelection } from '@tiptap/pm/state'
import * as yt from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { type AwarenessLike, createDocEditor } from '../../src/browser'
import { editorOf } from '../../src/internal'
import { tabBody } from '../../src/tabs'
import { installDom } from './dom'

export interface HumanBlock {
  id: string | null
  type: string
  text: string
}

export interface Human {
  ydoc: Y.Doc
  blocks(): HumanBlock[]
  /** 文書の中の marker という文字の直後に、1文字ずつ打つ（項目やセルの中にも打てる）。無ければ false。 */
  typeAfter(marker: string, text: string): boolean
  /** ブロックの中の offset の位置にカーソルを置く（awareness に出る）。 */
  placeCursor(id: string, offset: number): void
  /** 文書の全部の文字（ブロックの順に、| でつなぐ）。 */
  allText(): string
  setHeading(id: string, level: number): void
  /** marker という文字を持つチェックリストの項目の印を変える（属性の上書き）。無ければ false。 */
  setChecked(marker: string, checked: boolean): boolean
  /** 見出しの段と、チェックリストの印を、文書の順に並べた文字（例: "h1 c0"）。 */
  marks(): string
  destroy(): void
}

export function createHuman(ydoc: Y.Doc, awareness: AwarenessLike | null, tabId: string, name: string): Human {
  installDom()
  const element = document.createElement('div')
  document.body.appendChild(element)
  const handle = createDocEditor({
    element,
    doc: ydoc,
    tabId,
    ...(awareness ? { awareness, user: { name, color: '#2563eb' } } : {}),
  })
  const editor = editorOf.get(handle)
  if (!editor) throw new Error('the editor did not start')
  const fragment = tabBody(ydoc, tabId)
  const binding = () => {
    const state = yt.ySyncPluginKey.getState(editor.state)
    if (!state) throw new Error('the collaboration plugin is not running')
    return state.binding
  }

  // biome-ignore lint/suspicious/noExplicitAny: ProseMirror の節の型は、このテストの道具の中だけで使う
  const find = (id: string): { node: any; pos: number } => {
    // biome-ignore lint/suspicious/noExplicitAny: 同上
    let hit: { node: any; pos: number } | null = null
    editor.state.doc.forEach((node, pos) => {
      if (!hit && node.attrs.id === id) hit = { node, pos }
    })
    if (!hit) throw new Error(`block not found in the editor: ${id}`)
    return hit
  }
  const select = (pos: number) =>
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)))

  return {
    ydoc,
    blocks() {
      const out: HumanBlock[] = []
      editor.state.doc.forEach((node) => {
        out.push({ id: node.attrs.id ?? null, type: node.type.name, text: node.textContent })
      })
      return out
    },
    typeAfter(marker, text) {
      let at = -1
      editor.state.doc.descendants((node, pos) => {
        if (at < 0 && node.isText && node.text?.includes(marker)) at = pos + node.text.indexOf(marker) + marker.length
      })
      if (at < 0) return false
      for (const ch of text) {
        // キーを1つ打つのと同じ（ProseMirror の handleTextInput がすること）。
        editor.view.dispatch(editor.state.tr.insertText(ch, at))
        at += ch.length
      }
      return true
    },
    placeCursor(id, offset) {
      // 画面にフォーカスが無いと、Tiptap はカーソルを出さない。テストでは、同じ形の値を自分で出す。
      if (!awareness) return
      const pos = find(id).pos + 1 + offset
      const rel = Y.relativePositionToJSON(yt.absolutePositionToRelativePosition(pos, fragment, binding().mapping))
      awareness.setLocalStateField('cursor', { anchor: rel, head: rel })
    },
    allText() {
      return editor.state.doc.textBetween(0, editor.state.doc.content.size, '|')
    },
    setHeading(id, level) {
      select(find(id).pos + 1)
      editor.commands.setNode('heading', { level })
    },
    setChecked(marker, checked) {
      let at = -1
      let attrs: Record<string, unknown> | null = null
      editor.state.doc.descendants((node, pos) => {
        if (at < 0 && node.type.name === 'taskItem' && node.textContent.includes(marker)) {
          at = pos
          attrs = node.attrs
        }
      })
      if (at < 0) return false
      editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { ...(attrs ?? {}), checked }))
      return true
    },
    marks() {
      const out: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'heading') out.push(`h${node.attrs.level}`)
        if (node.type.name === 'taskItem') out.push(`c${node.attrs.checked ? 1 : 0}`)
      })
      return out.join(' ')
    },
    destroy() {
      handle.destroy()
      element.remove()
    },
  }
}
