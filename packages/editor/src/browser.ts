// 画面のエディター（このパッケージの裏）。画面は createDocEditor と下の操作だけを使い、Tiptap を読み込まない。
// DOM が要る（"@app/editor/browser" から読み込む。サーバーからは読み込まない）。
//
// ここでしないこと（T2a-5 の画面の仕事）: 部屋の通信の受け口での日本語入力の守り、大きい文書の扱い、道具の帯。
// 守りに要るものだけを渡す: isComposing()、flushInput() と、変換・フォーカスの出来事。
// 入れ子の深さ（MAX_DEPTH）を超える手元の編集は、エディターが通さない（部屋は、超える更新を断るため。T2a-5）。
import { Editor, Extension } from '@tiptap/core'
import Collaboration, { isChangeOrigin } from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import type { Node as PMNode } from '@tiptap/pm/model'
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView, type NodeView } from '@tiptap/pm/view'
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  yCursorPlugin,
  ySyncPluginKey,
} from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { type CommentAnchor, COMMENT_ANCHOR_VERSION, isCommentAnchor } from './anchor'
import { editorOf } from './internal'
import { HEADING_LEVELS, extensions } from './schema'
import { MAX_DEPTH } from './validate'
import { type EditorNarrow, narrowHistoryProblem, narrowPlugin, narrowRules } from './narrow'
import { tabBody } from './tabs'
import type { DocNode } from './types'
import { isAttachmentId, isChipDate, isPersonId, MAX_ALT } from './rules'
import { type ChipOptions, chipKey, chipsPlugin, type MentionQuery } from './chips'
import { attachReadOnlyKeys } from './readonly-keys'
import { type DiagramOptions, diagramNodeViews } from './diagram-view'
import { isSafeUrl } from './url'

/** カーソルの拡張が使う、y-protocols の Awareness の一部。 */
export interface AwarenessLike {
  // biome-ignore lint/suspicious/noExplicitAny: y-protocols の Awareness の形だけを写した型
  getLocalState(): any
  // biome-ignore lint/suspicious/noExplicitAny: y-protocols の Awareness の形だけを写した型
  setLocalStateField(field: string, value: any): void
  // biome-ignore lint/suspicious/noExplicitAny: y-protocols の Awareness の形だけを写した型
  on(event: string, fn: (...args: any[]) => void): void
  // biome-ignore lint/suspicious/noExplicitAny: y-protocols の Awareness の形だけを写した型
  off(event: string, fn: (...args: any[]) => void): void
  // biome-ignore lint/suspicious/noExplicitAny: y-protocols の Awareness の形だけを写した型
  getStates(): Map<number, any>
}

export interface DocEditorOptions {
  /** エディターを置く場所。 */
  element: HTMLElement
  /** 共有の文書と、編集するタブ。 */
  doc: Y.Doc
  tabId: string
  /** ほかの人とエージェントの名前つきカーソル用。無ければカーソルは出ない。 */
  awareness?: AwarenessLike
  /** ほかの人に見える自分（名前は部屋が入れたもの）。 */
  user?: { name: string; color: string }
  /** 閲覧・コメントの人は false。既定は true。 */
  editable?: boolean
  /** 編集する欄の、読み上げ用の名前。 */
  label?: string
  /**
   * エディターの中の部品の、読み上げの名前（画面の言葉で作る。`@app/editor` は言葉を持たない）。
   * 無いものは Tiptap の既定（英語）。
   */
  labels?: {
    /** チェックリストの箱。`text` は項目の文字（空のこともある）、`checked` は済みか。 */
    checkbox?(text: string, checked: boolean): string
  }
  /**
   * 手元の1回の変更で入れてよい文字のバイト数（UTF-8）。越える変更（大きい貼り付けなど）は通さず、出来事
   * `tooLarge` で知らせる（部屋の1通の上限を越えると、部屋が接続を閉じ、書いた分を失うため）。無ければ見ない。
   */
  maxChangeBytes?: number
  /**
   * ほかの人とエージェントのカーソルの描き方（画面の見た目の決まりで描く）。無ければ Tiptap の既定。
   * 渡すのは、部屋が入れた `user` の id・name・kind だけ（文字列でないものは捨てる）。
   */
  /**
   * 画像（T2a-7）。文書の画像は添付の ID だけを持つので、描く URL は画面が決める（文書の中の URL は使わない）。
   * 無ければ、画像は URL 無しで描かれる（見えない）。`src` が null を返す ID も描かない。
   */
  images?: {
    src(attachment: string): string | null
    /** 画像を読めなかったときに出す言葉（代替の文字の前に付ける）。 */
    brokenLabel: string
  }
  /**
   * 画像のファイルを貼り付けた・落とした（T2a-7）。打てるときだけ呼ぶ。ファイルの上げ方と、上げた後の
   * `insertImage` は画面がする。落としたときは、落とした所にカーソルを置いてから呼ぶ。
   */
  onImageFiles?(files: File[]): void
  /**
   * 置ける部品を狭める（スライドの欄。TL-4）。無ければ、今までと全く同じ（文書の画面は渡さない）。決まりの中身（schema・
   * 検査・Markdown）は変えず、手元の編集だけを狭める（narrow.ts の頭）。
   */
  narrow?: EditorNarrow
  /**
   * `narrow`: 日本語入力の確定の後に、その入力で自分が足した字を、決まりを越えたので戻した（SPEC v07 L13。TF-3）。
   * 戻した字（打った順）を渡す。画面は「保存できなかった文字」と同じ知らせに入れて、写せるようにする。
   */
  onNarrowRevert?(text: string): void
  /**
   * チップ（T2b-7。chips.ts）。メンションの名前と日付の言葉の描き方、`@` の候補のキー。無ければ、チップは `@`・日付の
   * 素の形で描かれ、`@` の候補（`mention` の出来事）も出ない（スライドの欄は渡さない）。
   */
  chips?: ChipOptions
  /**
   * 図とグラフ（T2b-12。diagram-view.ts）。言語が `mermaid`・`chart` のコードの塊を、絵と文の形で描く。絵を作るのは
   * 画面（`render`）。無ければ、今までどおりのコードの塊（スライドの欄は渡さない）。
   */
  diagrams?: DiagramOptions
  caret?: {
    render(peer: CaretPeer): HTMLElement
    /** 選んだ範囲の飾り（class か style）。 */
    selection(peer: CaretPeer): { class?: string; style?: string }
  }
}

/**
 * 欄を狭める決まり（TL-4。narrow.ts）。どれも、置ける・使えるなら true を返す関数で渡す（決まりは呼ぶ側が持つ。
 * `@app/slides` の `slotAllowsChild`・`slotAllowsMark`）。`ancestors` は、根（欄）から親までの節の種類（根の直下は空）。
 * `maxBlocks` はいちばん上の階のブロックの数、`maxChars` は字数（コードポイント。hardBreak は1字）の上限。
 */
export type { EditorNarrow } from './narrow'
export type { DiagramOptions, DiagramResult } from './diagram-view'
export { DIAGRAM_DELAY_MS } from './diagram-view'
export type { ChipOptions, MentionQuery } from './chips'

/** カーソルを描くときに渡す、相手1人ぶん。どれも部屋が入れた値（無いこともある）。 */
export interface CaretPeer {
  clientId: number
  id: string | null
  name: string | null
  /** `agent` ならエージェント（部屋が入れる。T2a-3・T2a-4）。 */
  kind: string | null
}

export type HeadingLevel = (typeof HEADING_LEVELS)[number]

/** 道具の帯とショートカットが使える操作の全部。 */
export type EditorCommand =
  | { type: 'bold' | 'italic' | 'strike' | 'code' }
  | { type: 'paragraph' }
  | { type: 'heading'; level: HeadingLevel }
  | { type: 'bulletList' | 'orderedList' | 'taskList' | 'blockquote' | 'codeBlock' }
  | { type: 'horizontalRule' | 'hardBreak' }
  | { type: 'setLink'; href: string }
  | { type: 'unsetLink' }
  | { type: 'insertTable'; rows: number; cols: number }
  | {
      type:
        | 'addRowBefore'
        | 'addRowAfter'
        | 'addColumnBefore'
        | 'addColumnAfter'
        | 'deleteRow'
        | 'deleteColumn'
        | 'deleteTable'
    }
  | { type: 'undo' | 'redo' }
  /** 今の選んだ所に文字を入れる（打鍵と同じ取引。読むだけのときは何もしない）。 */
  | { type: 'insertText'; text: string }
  /**
   * 今の選んだ所に、リンクつきの文字を入れる（選んだ文字が無いときの、道具の帯のリンク。T2a-6）。文字は文字のまま
   * 入れる（HTML にしない）。URL は setLink と同じ決まり（許さない URL なら false）。
   */
  | { type: 'insertLink'; text: string; href: string }
  /**
   * 今の選んだ所に画像を入れる（T2a-7）。`attachment` は、その文書の添付の ID だけ（形が合わなければ false）。
   * 代替の文字は `MAX_ALT` 字まで（越える分は切る）。
   */
  | { type: 'insertImage'; attachment: string; alt?: string }
  /**
   * 選んでいる画像の代替の文字を直す（T2b-5）。画像を選んでいない（`selectedImage()` が null）ときは false。
   * `MAX_ALT` 字まで（越える分は切る）。前後の空白を除いて空なら、代替の文字を外す（飾りの画像）。
   */
  | { type: 'setImageAlt'; alt: string }
  /**
   * そのタブから、その添付を指す画像を全部外す（T2b-5。上げた直後の取り消し）。1つも無ければ false。取り消しの履歴に入る
   * （Ctrl/⌘+Z で戻せる）。
   */
  | { type: 'removeImages'; attachment: string }
  /**
   * メンションのチップを入れる（T2b-7）。`from`〜`to`（`mentionQuery()` の範囲。打った `@…`）を置き換え、後ろに空白を
   * 1つ置く。範囲が無ければ、カーソルの所に入れる。人の ID の形が合わなければ false。**その人が文書を見られるかは、
   * 呼ぶ側が候補で絞る**（エディターは ID の形だけを見る）。
   */
  | { type: 'insertMention'; person: string; from?: number; to?: number }
  /** 日付のチップを入れる（T2b-7）。`date` は `YYYY-MM-DD`（暦に無い日なら false）。範囲は insertMention と同じ。 */
  | { type: 'insertDate'; date: string; from?: number; to?: number }

/** 選んでいる画像（T2b-5）。 */
export interface SelectedImage {
  /** 添付の ID（形が合わなければ null）。 */
  attachment: string | null
  alt: string | null
}

/** 選んだ所で「入っている」状態（押されたボタンの表示用）。 */
export type ActiveQuery =
  | { type: 'bold' | 'italic' | 'strike' | 'code' | 'link' }
  | { type: 'paragraph' | 'bulletList' | 'orderedList' | 'taskList' | 'blockquote' | 'codeBlock' | 'table' }
  | { type: 'heading'; level: HeadingLevel }

export type EditorEvent =
  | 'change'
  | 'selection'
  | 'focus'
  | 'blur'
  | 'compositionstart'
  | 'compositionend'
  /** 大きすぎる変更を通さなかった（`maxChangeBytes`）。 */
  | 'tooLarge'
  /** 入れ子が深すぎる手元の変更を通さなかった（`MAX_DEPTH`。T2a-6 の道具の帯が理由を出す）。 */
  | 'tooDeep'
  /** コメントの印が文字に付いているスレッドの組（`liveComments`）が変わった（T2a-8）。 */
  | 'comments'
  /** `narrow`: 貼り付けから、置けない部品・使えない書式を外して入れた。 */
  | 'narrowed'
  /** `narrow`: 置けない部品を作る手元の編集を通さなかった（見出しのショートカット、題の Enter など）。 */
  | 'notAllowed'
  /**
   * `narrow`: 日本語入力の後、戻すかどうかを見る**直前**（同じ流れの中で呼ぶ）。日本語入力の守り（web の ime-guard）は、
   * ここで、変換の間にためた相手の更新を当てる。当ててから見ないと、相手の更新が届いたこと・相手の字を知らずに決める
   * （コードレビュー TF-3 の2往復め）。
   */
  | 'beforeInputCheck'
  /** `narrow`: 字数の上限を越える手元の編集を通さなかった。 */
  | 'tooLong'
  /** `chips`: カーソルの前の `@…`（`mentionQuery()`）が変わった・無くなった（T2b-7）。 */
  | 'mention'
  /**
   * 手元の編集で中身が変わった（相手の変更・選び・飾りだけの取引では出ない）。`change` は取引ごとに出る（コメントの印の
   * 描き直し、相手のカーソルなど、人が何もしなくても出る）ので、「次に打ったら消す」表示はこちらを使う（TF-8）。
   * 自分の取り消し・やり直しでも出る（Y の UndoManager を通って同期の取引として戻るが、印 `isUndoRedoOperation` で分かる）。
   */
  | 'localEdit'

export type { CommentAnchor } from './anchor'
export { isCommentAnchor } from './anchor'

/** 選んだ文字へのコメントの材料（T2a-8）。位置は本文の外（コメントの表）に持つ。 */
export interface CommentTarget {
  anchor: CommentAnchor
  /** 選んだ文字の写し（ブロックの間は改行）。 */
  quote: string
  /** 選んだ範囲の始まりを含むブロック（項目・セル）の ID。 */
  blockId: string | null
}

/** 本文に描くコメントの印（T2a-8）。`anchor` は、ほかの人が送った値（形を確かめてから使う）。 */
export interface CommentMark {
  id: string
  anchor: unknown
  /** 選んでいるスレッド（濃く描く）。 */
  active?: boolean
  /** 解決済み（色を付けずに描く。印が残っているかは、ほかと同じく数える）。 */
  resolved?: boolean
}

/** 選んだ範囲の、画面の上の位置（ビューポートの座標。浮く帯を置くため）。left は始まりの字の横の位置。 */
export interface SelectionBox {
  top: number
  bottom: number
  left: number
  right: number
}

export interface DocEditor {
  /** 操作を行う。ここでできないとき（setLink では、許さない URL のとき）は false。 */
  run(command: EditorCommand): boolean
  /** 今その操作ができるか（ボタンを押せなくするため）。 */
  can(command: EditorCommand): boolean
  isActive(query: ActiveQuery): boolean
  /** 選んだ所のリンクの URL（あれば）。 */
  linkHref(): string | null
  /** 画像を1つ選んでいれば、その画像（T2b-5）。読むだけでも答える。 */
  selectedImage(): SelectedImage | null
  /**
   * 文字を選んでいるときの、その範囲の画面の上の位置（浮く帯を置くため。T2a-6）。選んでいない（カーソルだけ）、
   * または位置を測れないときは null。
   */
  selectionBox(): SelectionBox | null
  /** 文字を選んでいるか（カーソルだけなら false）。位置を測れなくても答える。 */
  hasSelection(): boolean
  setEditable(editable: boolean): void
  /** 編集する欄の読み上げの名前を替える（文書のタブの名前が変わったとき。T2b-9）。 */
  setLabel(label: string): void
  isEditable(): boolean
  /** 日本語入力などで変換している間は true。 */
  isComposing(): boolean
  /** ブラウザーが書き換えたまま、まだ読んでいない編集の欄の中身を、今読む（変換の確定の後に使う）。 */
  flushInput(): void
  /** 中身が空の段落1つだけか（案内の文を出すため）。 */
  isEmpty(): boolean
  focus(): void
  /** エディターの出来事を聞く。聞くのをやめる関数を返す。 */
  on(event: EditorEvent, fn: () => void): () => void
  /** エディターが今持っているタブの中身（素の JSON のブロック）。 */
  content(): DocNode[]
  /**
   * 今選んでいる文字へのコメントの材料（T2a-8）。文字を選んでいない・選んだ所に文字が無いときは null。
   * 読むだけ（閲覧・コメントの人）でも答える（本文は変えない）。
   */
  commentTarget(): CommentTarget | null
  /** 本文に描くコメントの印を、丸ごと入れ替える（T2a-8）。本文は変えない（取り消しの履歴にも入らない）。 */
  setCommentMarks(marks: CommentMark[]): void
  /** 印が今、文字に付いているスレッドの ID（付いていた文字が全部消えた・位置が読めないものは入らない）。 */
  liveComments(): ReadonlySet<string>
  /** そのスレッドの印の文字を選び、見える所まで巻く。印が無ければ false。 */
  revealComment(id: string): boolean
  /**
   * 印のある各スレッドの、印の始まりの字の上端（ビューポートの座標。T2b-13 の本文の横のコメント）。同じ文字に付いた
   * スレッドは、描く要素が1つにまとまる（属性は後のもの）ので、DOM を探さずに、ここで位置から測る。測れない印は入らない。
   */
  commentTops(): Map<string, number>
  /** カーソルの前の `@…`（T2b-7。`chips` を渡したときだけ。打てないときは null。変換中も答える: 名前を日本語で打つため）。 */
  mentionQuery(): MentionQuery | null
  /** `@…` の始まりの画面の上の位置（選び窓を置くため）。無いときは null。 */
  mentionBox(): SelectionBox | null
  /** チップを描き直す（名前を読み直した後。文書は変えない）。 */
  refreshChips(): void
  /** 図とグラフを描き直す（色の組が変わった後など。文書は変えない）。`diagrams` を渡したときだけ効く。 */
  refreshDiagrams(): void
  destroy(): void
}

const MAX_TABLE = 50

const encoder = new TextEncoder()

/** その位置を含む、いちばん近い ID つきの節の ID（ブロック・項目・セル）。 */
function blockIdAt(doc: PMNode, pos: number): string | null {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)))
  for (let d = $pos.depth; d > 0; d--) {
    const id = $pos.node(d).attrs.id
    if (typeof id === 'string') return id
  }
  return null
}

interface SyncBinding {
  doc: Y.Doc
  type: Y.XmlFragment
  mapping: Map<unknown, unknown>
}
const bindingOf = (state: EditorState): SyncBinding | null =>
  ((ySyncPluginKey.getState(state) as { binding?: SyncBinding } | undefined)?.binding ?? null) as SyncBinding | null

/**
 * 自分のカーソルを、ほかの人の変更の後も同じ字の間に保つ（T2a-5 で見つけた @tiptap/y-tiptap 3.3.1 の不具合の手当て）。
 * y-tiptap は、相手の変更を当てた後、自分の選択を Yjs の相対の位置から戻すが、「同じ段落の文字が変わった」だけで
 * 位置を疑い（isMisresolvedAfterStructuralChange）、古い段落の中の古い字数の所へ戻す。同じ段落を2人で打つと、
 * 相手が前に打った分だけ自分のカーソルが左へずれ、打った字の並びが崩れる（「以上です。」→「以す。で上」）。
 * ここでは、自分の選択の Yjs の相対の位置を、手元の取引のたびに覚え、相手の変更の取引の後に、それを読み直す。
 * 読み直した位置が、前と同じブロック（ID）の中なら、その位置に直す。違うブロックになる（エージェントが段落を
 * 入れ直したなど）ときは、y-tiptap の答えのままにする。**y-tiptap を上げるときに、この手当てが要るかを見直す。**
 */
function keepCaretPlugin(isRemote: (tr: Transaction) => boolean): Plugin {
  let saved: { anchor: Y.RelativePosition; head: Y.RelativePosition; a: string | null; h: string | null } | null = null
  return new Plugin({
    key: new PluginKey('keepCaret'),
    view: () => ({
      update: (view) => {
        const binding = bindingOf(view.state)
        if (!binding) return
        const { anchor, head } = view.state.selection
        try {
          saved = {
            anchor: absolutePositionToRelativePosition(anchor, binding.type, binding.mapping as never),
            head: absolutePositionToRelativePosition(head, binding.type, binding.mapping as never),
            a: blockIdAt(view.state.doc, anchor),
            h: blockIdAt(view.state.doc, head),
          }
        } catch {
          saved = null
        }
      },
    }),
    appendTransaction: (trs, _old, state) => {
      if (!saved || !trs.some((tr) => tr.docChanged && isRemote(tr))) return null
      const binding = bindingOf(state)
      if (!binding) return null
      let a: number | null
      let h: number | null
      try {
        a = relativePositionToAbsolutePosition(binding.doc, binding.type, saved.anchor, binding.mapping as never)
        h = relativePositionToAbsolutePosition(binding.doc, binding.type, saved.head, binding.mapping as never)
      } catch {
        return null
      }
      if (a === null || h === null || a > state.doc.content.size || h > state.doc.content.size) return null
      if (blockIdAt(state.doc, a) !== saved.a || blockIdAt(state.doc, h) !== saved.h) return null
      const { anchor, head } = state.selection
      if (anchor === a && head === h) return null
      try {
        const selection = TextSelection.between(state.doc.resolve(a), state.doc.resolve(h))
        return state.tr.setSelection(selection).setMeta('addToHistory', false)
      } catch {
        return null
      }
    },
  })
}

/** 相手の状態の `cursor`（anchor と head）が、この文書の位置として読めるか。 */
function readableCursor(doc: Y.Doc, state: unknown): boolean {
  const cursor = (state as { cursor?: unknown } | null)?.cursor
  if (cursor === null || cursor === undefined) return true // カーソル無し（描かない。ほかは見る）。
  if (typeof cursor !== 'object') return false
  const { anchor, head } = cursor as { anchor?: unknown; head?: unknown }
  for (const pos of [anchor, head]) {
    if (typeof pos !== 'object' || pos === null) return false
    try {
      Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(pos), doc)
    } catch {
      return false
    }
  }
  return true
}

/** 取引が入れる文字のバイト数（UTF-8）が `max` を越えるか。 */
function insertsTooMuch(tr: Transaction, max: number): boolean {
  let chars = 0
  const texts: string[] = []
  for (const step of tr.steps) {
    const slice = (
      step as unknown as {
        slice?: { content: { size: number; textBetween(a: number, b: number, s: string, l: string): string } }
      }
    ).slice
    if (!slice || slice.content.size === 0) continue
    const text = slice.content.textBetween(0, slice.content.size, '\n', '\n')
    chars += text.length
    texts.push(text)
  }
  // 1文字は UTF-8 で3バイトまで（サロゲートの対は2文字で4バイト）。届かない長さなら、数えない。
  if (chars * 3 <= max) return false
  return texts.reduce((n, t) => n + encoder.encode(t).byteLength, 0) > max
}

const str = (v: unknown) => (typeof v === 'string' ? v : null)
const peerOf = (user: Record<string, unknown>): CaretPeer => ({
  clientId: typeof user.clientId === 'number' ? user.clientId : 0,
  id: str(user.id),
  name: str(user.name),
  kind: str(user.kind),
})

/**
 * 手元の編集が、入れ子の深さ（MAX_DEPTH。本文の直下の節が 1）を超える節を作るなら、その取引を通さない。
 * 部屋は、超える更新を断り、その人の編集を止めるため（T2a-2）。見るのは、取引で変わった所だけ。
 * ほかの人から届いた取引は止めない（止めると、文書が部屋とずれる）。
 */
function tooDeep(tr: Transaction): boolean {
  const doc = tr.doc
  const size = doc.content.size
  let deep = false
  tr.mapping.maps.forEach((map, i) => {
    if (deep) return
    // 1つの段の、変わった所の端から端まで（入れ子を下げる・上げる段は、包む節の両端だけを「変わった」と言い、
    // 間の中身は深さだけが変わるため、両端の間を全部見る）。
    let start = Number.POSITIVE_INFINITY
    let end = Number.NEGATIVE_INFINITY
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      start = Math.min(start, newStart)
      end = Math.max(end, newEnd)
    })
    if (start > end) return
    const rest = tr.mapping.slice(i + 1)
    const from = Math.max(0, rest.map(start, -1))
    const to = Math.min(size, rest.map(end, 1))
    doc.nodesBetween(from, to, (node, pos) => {
      if (deep || node.isText) return false
      if (doc.resolve(pos).depth + 1 > MAX_DEPTH) deep = true
      return !deep
    })
  })
  return deep
}

// ---- コメントの印（T2a-8） ------------------------------------------------------------------------

interface CommentMarksState {
  marks: CommentMark[]
  deco: DecorationSet
}
const commentMarksKey = new PluginKey<CommentMarksState>('commentMarks')
const COMMENT_CLASS = 'doc-comment'
const COMMENT_ACTIVE_CLASS = 'doc-comment-active'
const COMMENT_RESOLVED_CLASS = 'doc-comment-resolved'

/** 範囲の始まりの位置: 最初の字に付ける（assoc 0）。前に打っても、範囲に入らない。 */
function startPosition(pos: number, binding: SyncBinding): Y.RelativePosition {
  const left = absolutePositionToRelativePosition(pos, binding.type, binding.mapping as never)
  const abs = Y.createAbsolutePositionFromRelativePosition(left, binding.doc)
  if (abs && abs.type instanceof Y.XmlText) return Y.createRelativePositionFromTypeIndex(abs.type, abs.index, 0)
  return left
}

/** コメントの位置を、今の文書の位置（from < to）に読む。読めない・字が残っていなければ null。 */
function resolveAnchor(state: EditorState, value: unknown): { from: number; to: number } | null {
  if (!isCommentAnchor(value)) return null
  const binding = bindingOf(state)
  if (!binding) return null
  try {
    const start = Y.createRelativePositionFromJSON(value.start)
    const end = Y.createRelativePositionFromJSON(value.end)
    // 根の型の名前（tname）で指す位置は、この文書にある型だけ。Yjs は無い名前の型を、読むだけで文書に足してしまう
    // （見る人のページの Y.Doc に空の型が増える。T2a-8 のレビューの気づき1）。
    for (const pos of [start, end]) {
      if (pos.tname !== null && !binding.doc.share.has(pos.tname)) return null
    }
    const from = relativePositionToAbsolutePosition(binding.doc, binding.type, start, binding.mapping as never)
    const to = relativePositionToAbsolutePosition(binding.doc, binding.type, end, binding.mapping as never)
    const size = state.doc.content.size
    if (from === null || to === null || from < 0 || to > size || from >= to) return null
    // 間に字が1つも無ければ（ブロックの境だけ）、消えたのと同じ。
    if (state.doc.textBetween(from, to, '', '') === '') return null
    return { from, to }
  } catch {
    return null
  }
}

function commentDecoration(mark: CommentMark, range: { from: number; to: number }): Decoration {
  return Decoration.inline(
    range.from,
    range.to,
    {
      class: [COMMENT_CLASS, mark.active ? COMMENT_ACTIVE_CLASS : '', mark.resolved ? COMMENT_RESOLVED_CLASS : '']
        .filter(Boolean)
        .join(' '),
      'data-comment-thread': mark.id,
    },
    { threadId: mark.id, inclusiveStart: false, inclusiveEnd: false },
  )
}

function buildCommentDecorations(state: EditorState, marks: CommentMark[]): DecorationSet {
  const decorations: Decoration[] = []
  for (const mark of marks) {
    const range = resolveAnchor(state, mark.anchor)
    if (range) decorations.push(commentDecoration(mark, range))
  }
  return DecorationSet.create(state.doc, decorations)
}

/**
 * ほかの人の取引（部屋から届いた変更）の後の印（波2の小さな直し 7。T2a-8 のレビューの気づき3）。
 * y-tiptap は、変わった根のブロックの範囲だけを差し替える。だから、前の印を取引の位置の写し（mapping）でずらし、
 * Yjs の位置から読み直すのは、変わった範囲に触れる印と、前に描けていなかった印だけにする（全部を読み直すと、
 * 1つの位置を読むのに文書の頭からの大きさを数えるので、コメントの多い大きい文書で、相手の1字ごとに重くなる）。
 * 結果は、全部を読み直したときと同じ（テストで比べている）。
 */
function refreshCommentDecorations(tr: Transaction, prev: CommentMarksState, state: EditorState): DecorationSet {
  if (prev.marks.length === 0) return DecorationSet.empty
  // 変わった範囲（新しい文書の位置）。
  const changed: [number, number][] = []
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1)
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      changed.push([rest.map(newStart, -1), rest.map(newEnd, 1)])
    })
  })
  if (changed.length === 0) return prev.deco.map(tr.mapping, tr.doc)
  const mapped = new Map<string, Decoration>()
  for (const d of prev.deco.map(tr.mapping, tr.doc).find()) {
    const id = (d.spec as { threadId?: unknown }).threadId
    if (typeof id === 'string' && d.to > d.from) mapped.set(id, d)
  }
  const touches = (d: Decoration) => changed.some(([from, to]) => d.from <= to && d.to >= from)
  const decorations: Decoration[] = []
  for (const mark of prev.marks) {
    const kept = mapped.get(mark.id)
    if (kept && !touches(kept)) {
      decorations.push(kept)
      continue
    }
    const range = resolveAnchor(state, mark.anchor)
    if (range) decorations.push(commentDecoration(mark, range))
  }
  return DecorationSet.create(state.doc, decorations)
}

const liveIn = (deco: DecorationSet): Set<string> => {
  const ids = new Set<string>()
  for (const d of deco.find()) {
    const id = (d.spec as { threadId?: unknown }).threadId
    if (typeof id === 'string' && d.to > d.from) ids.add(id)
  }
  return ids
}

/**
 * コメントの印を描く。印の位置は、ほかの人とエージェントの変更（部屋から届く取引）の後は Yjs の相対の位置から読み直し、
 * 自分の手元の変更の後は、その変更の位置の写し（mapping）でずらす（手元の変更は、描いた後に Yjs へ書かれるため。
 * 同じ決まり（始まりは字の右、終わりは字の左に付く）なので、どちらで読んでも同じ所になる）。
 */
function commentMarksPlugin(isRemote: (tr: Transaction) => boolean, changed: () => void): Plugin<CommentMarksState> {
  let shown = new Set<string>()
  return new Plugin<CommentMarksState>({
    key: commentMarksKey,
    state: {
      init: () => ({ marks: [], deco: DecorationSet.empty }),
      apply(tr, prev, _old, state) {
        const next = tr.getMeta(commentMarksKey) as CommentMark[] | undefined
        if (next) return { marks: next, deco: buildCommentDecorations(state, next) }
        if (!tr.docChanged) return prev
        if (isRemote(tr)) return { marks: prev.marks, deco: refreshCommentDecorations(tr, prev, state) }
        return { marks: prev.marks, deco: prev.deco.map(tr.mapping, tr.doc) }
      },
    },
    props: {
      decorations: (state) => commentMarksKey.getState(state)?.deco ?? DecorationSet.empty,
    },
    view: () => ({
      update: (view) => {
        const live = liveIn(commentMarksKey.getState(view.state)?.deco ?? DecorationSet.empty)
        if (live.size === shown.size && [...live].every((id) => shown.has(id))) return
        shown = live
        queueMicrotask(changed)
      },
    }),
  })
}

// ---- 画像（T2a-7） ----------------------------------------------------------------------------

/** 画像のファイルだけ（貼り付け・落としたものから）。 */
function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((f) => f.type.startsWith('image/'))
}

/**
 * 画像の描き方。URL は画面の `src` だけで決める（文書の属性は添付の ID と代替の文字だけ）。読めなければ、決まった言葉と
 * 代替の文字を出す（文字として入れる。HTML にしない）。描くのは <img> だけなので、中身にスクリプトがあっても動かない。
 */
function imageNodeView(images: NonNullable<DocEditorOptions['images']>) {
  return (node: PMNode): NodeView => {
    const dom = document.createElement('figure')
    dom.className = 'doc-image'
    dom.contentEditable = 'false'
    const img = document.createElement('img')
    img.draggable = false
    img.decoding = 'async'
    img.loading = 'lazy'
    img.referrerPolicy = 'no-referrer'
    const broken = document.createElement('figcaption')
    broken.className = 'doc-image-broken'
    dom.append(img, broken)
    let current: PMNode | null = null
    const markBroken = () => {
      dom.dataset.state = 'broken'
      const alt = typeof current?.attrs.alt === 'string' ? current.attrs.alt : ''
      broken.textContent = alt ? `${images.brokenLabel} ${alt}` : images.brokenLabel
    }
    img.addEventListener('load', () => {
      dom.dataset.state = 'ready'
      broken.textContent = ''
    })
    img.addEventListener('error', markBroken)
    const show = (next: PMNode) => {
      const same = current !== null && current.attrs.attachment === next.attrs.attachment
      current = next
      const id = next.attrs.attachment
      const alt = typeof next.attrs.alt === 'string' ? next.attrs.alt : ''
      img.alt = alt
      if (same) {
        // 代替の文字だけが変わった（T2b-5）: 読めない画像の言葉も、新しい代替の文字にする。
        if (dom.dataset.state === 'broken') markBroken()
        return
      }
      const src = isAttachmentId(id) ? images.src(id) : null
      if (isAttachmentId(id)) dom.dataset.attachment = id
      else delete dom.dataset.attachment
      if (src === null) {
        img.removeAttribute('src')
        markBroken()
        return
      }
      dom.dataset.state = 'loading'
      broken.textContent = ''
      img.src = src
    }
    show(node)
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false
        show(next)
        return true
      },
      selectNode() {
        dom.classList.add('ProseMirror-selectednode')
      },
      deselectNode() {
        dom.classList.remove('ProseMirror-selectednode')
      },
      // 中の <img> の読み込み（属性の変化）は、文書の変更ではない。
      ignoreMutation: () => true,
    }
  }
}

/** 落とした所（画面の座標）にカーソルを置く。置けなければ何もしない。 */
function caretAtDrop(view: EditorView, event: DragEvent) {
  try {
    const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
    if (!at) return
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))))
  } catch {
    // 置けない所（かたまりの中など）。今のカーソルのまま入れる。
  }
}

export function createDocEditor(options: DocEditorOptions): DocEditor {
  const listeners = new Map<EditorEvent, Set<() => void>>()
  const emit = (e: EditorEvent) => {
    for (const fn of listeners.get(e) ?? []) fn()
  }
  const isRemote = (tr: unknown) => isChangeOrigin(tr as never)
  // 自分の取り消し・やり直し（UndoManager は手元の変更だけを持つ。相手の変更の取引には付かない印）。
  const isMyUndoRedo = (tr: Transaction) =>
    (tr.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined)?.isUndoRedoOperation === true
  // 入れ子の上限（と、狭めた欄の決まり。narrow）で、手元の取引を通さなかったか（run の答えに使う）。
  let refusedDeep = false
  const caret = options.caret
  const chips = options.chips ? chipsPlugin(options.chips, () => emit('mention')) : null
  const diagrams = options.diagrams ? diagramNodeViews(options.diagrams) : null
  const extra = [
    ...(diagrams
      ? [
          Extension.create({
            name: 'diagrams',
            addProseMirrorPlugins: () => [
              new Plugin({ key: new PluginKey('diagrams'), props: { nodeViews: { codeBlock: diagrams.nodeView } } }),
            ],
          }),
        ]
      : []),
    ...(chips
      ? [Extension.create({ name: 'chips', priority: 1100, addProseMirrorPlugins: () => [chips.plugin] })]
      : []),
    Collaboration.configure({ fragment: tabBody(options.doc, options.tabId) }),
    ...(options.awareness && caret
      ? [
          // カーソルは画面の決まりで描く。名前・id・種類は、awareness の状態の `user`（部屋が入れたもの）から、
          // 接続ごとに読む（Tiptap の CollaborationCaret は接続の番号を渡さず、名前の無い人に仮の名前を付けるため）。
          Extension.create({
            name: 'roomCarets',
            addProseMirrorPlugins: () => {
              const awareness = options.awareness as AwarenessLike
              const peer = (clientId: number): CaretPeer => {
                const user = awareness.getStates().get(clientId)?.user
                return peerOf({ ...(typeof user === 'object' && user !== null ? user : {}), clientId })
              }
              return [
                yCursorPlugin(awareness as never, {
                  // 相手が送ったカーソルは信じない: 読めない位置（形が違う・この文書に無い型）は描かない。描こうと
                  // すると y-tiptap が例外を投げ、ほかの人のカーソルの描き直しまで止まるため。
                  awarenessStateFilter: (mine: number, theirs: number, state: unknown) =>
                    mine !== theirs && readableCursor(options.doc, state),
                  cursorBuilder: (_user: unknown, clientId: number) => caret.render(peer(clientId)),
                  selectionBuilder: (_user: unknown, clientId: number) => caret.selection(peer(clientId)),
                }),
              ]
            },
          }),
        ]
      : options.awareness
        ? [
            CollaborationCaret.configure({
              provider: { awareness: options.awareness },
              user: options.user ?? { name: '', color: '#000000' },
            }),
          ]
        : []),
    Extension.create({
      name: 'keepCaret',
      addProseMirrorPlugins: () => [keepCaretPlugin((tr) => isRemote(tr))],
    }),
    Extension.create({
      name: 'commentMarks',
      addProseMirrorPlugins: () => [
        commentMarksPlugin(
          (tr) => isRemote(tr),
          () => emit('comments'),
        ),
      ],
    }),
    ...(options.images || options.onImageFiles
      ? [
          Extension.create({
            name: 'images',
            addProseMirrorPlugins: () => [
              new Plugin({
                key: new PluginKey('images'),
                props: {
                  ...(options.images ? { nodeViews: { image: imageNodeView(options.images) } } : {}),
                  handlePaste: (view, event) => {
                    const files = imageFiles(event.clipboardData?.files)
                    if (files.length === 0 || !options.onImageFiles || !view.editable) return false
                    options.onImageFiles(files)
                    return true
                  },
                  handleDrop: (view, event, _slice, moved) => {
                    if (moved) return false
                    const files = imageFiles((event as DragEvent).dataTransfer?.files)
                    if (files.length === 0 || !options.onImageFiles || !view.editable) return false
                    event.preventDefault()
                    caretAtDrop(view, event as DragEvent)
                    options.onImageFiles(files)
                    return true
                  },
                },
              }),
            ],
          }),
        ]
      : []),
    ...(options.narrow
      ? [
          Extension.create({
            name: 'narrow',
            // 取り消し・やり直しのキー: 決まりの外へ増えるなら、行わずに知らせる（Collaboration のキーより先に見る）。
            priority: 1000,
            addKeyboardShortcuts() {
              const guard = (which: 'undo' | 'redo') => () => {
                const problem = narrowHistoryProblem(this.editor.state, which, options.narrow as EditorNarrow)
                if (!problem) return false
                queueMicrotask(() => emit(problem))
                return true
              }
              return { 'Mod-z': guard('undo'), 'Mod-y': guard('redo'), 'Shift-Mod-z': guard('redo') }
            },
            addProseMirrorPlugins: () => [
              narrowPlugin(
                options.narrow as EditorNarrow,
                (tr) => isRemote(tr),
                emit,
                () => {
                  refusedDeep = true
                },
                (text) => options.onNarrowRevert?.(text),
                () => emit('beforeInputCheck'),
              ),
            ],
          }),
        ]
      : []),
    Extension.create({
      name: 'depthLimit',
      addProseMirrorPlugins: () => [
        new Plugin({
          key: new PluginKey('depthLimit'),
          filterTransaction: (tr) => {
            if (!tr.docChanged || isRemote(tr) || !tooDeep(tr)) return true
            // 通さなかったことを、操作（run）と画面に知らせる（ProseMirror は黙って捨て、Tiptap の操作は成功と答えるため）。
            refusedDeep = true
            queueMicrotask(() => emit('tooDeep'))
            return false
          },
        }),
      ],
    }),
    ...(options.maxChangeBytes !== undefined
      ? [
          Extension.create({
            name: 'changeLimit',
            addProseMirrorPlugins: () => [
              new Plugin({
                key: new PluginKey('changeLimit'),
                filterTransaction: (tr) => {
                  if (!tr.docChanged || isRemote(tr)) return true
                  if (!insertsTooMuch(tr, options.maxChangeBytes as number)) return true
                  queueMicrotask(() => emit('tooLarge'))
                  return false
                },
              }),
            ],
          }),
        ]
      : []),
  ]
  let editable = options.editable !== false
  let label = options.label
  const editor = new Editor({
    element: options.element,
    editable,
    extensions: extensions({ isRemote, extra, checkboxLabel: options.labels?.checkbox }),
    // 狭めた欄では、置けない部品を作る入力の決まり（`# ` → 見出し、`> ` → 引用など）を切る（打った字が消えないように。
    // 通さない見張りは narrowPlugin が持つ）。部品の拡張の名前は、節・書式の名前と同じ。
    ...(options.narrow ? narrowRules(options.narrow) : {}),
    editorProps: {
      // 読むだけのときは aria-readonly（読み上げと、自動の確かめが「打てない」と分かるように）。
      attributes: () => ({
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-readonly': editable ? 'false' : 'true',
        // 読むだけのときも、キーボードで入って選べる（読み上げ・写す・カーソルを相手に見せる）。
        tabindex: '0',
        ...(label ? { 'aria-label': label } : {}),
      }),
    },
  })

  editor.on('transaction', ({ transaction }) => {
    emit('change')
    if (transaction.docChanged && (!isRemote(transaction) || isMyUndoRedo(transaction))) emit('localEdit')
  })
  editor.on('selectionUpdate', () => emit('selection'))
  editor.on('focus', () => emit('focus'))
  editor.on('blur', () => emit('blur'))
  const dom = editor.view.dom
  const onStart = () => emit('compositionstart')
  // ProseMirror は compositionend で自分の変換の処理を終える。その後で知らせる。
  const onEnd = () => queueMicrotask(() => emit('compositionend'))
  dom.addEventListener('compositionstart', onStart)
  dom.addEventListener('compositionend', onEnd)
  // 読むだけのときも、キーボードで文字を選べる（T2b-4。readonly-keys.ts）。
  const detachReadOnlyKeys = attachReadOnlyKeys({
    dom,
    host: options.element,
    isEditable: () => editor.isEditable,
    readSelection: () => {
      const observer = (editor.view as unknown as { domObserver?: { flush?: () => void } }).domObserver
      observer?.flush?.()
    },
    revealSelection: () => {
      if (!editor.isDestroyed) editor.view.dispatch(editor.view.state.tr.scrollIntoView())
    },
    coordsAt: (node, offset) => {
      try {
        const c = editor.view.coordsAtPos(editor.view.posAtDOM(node, offset))
        return { top: c.top, bottom: c.bottom, left: c.left }
      } catch {
        return null
      }
    },
  })

  // 焦点は、操作の後に、すぐ本文へ戻す（Tiptap の focus は次の描画まで待つので、その間に押したキーが、道具の帯の
  // ボタンに届いたり、ブラウザーが動かしたカーソルが古い選択で上書きされたりする。T2a-6）。
  const focusNow = () => {
    if (editor.isDestroyed || editor.view.hasFocus()) return
    // 読むだけの間は ProseMirror の focus が何もしないので、欄そのものに焦点を入れる（「編集する」を押した直後は、
    // 打てるようになる前の一瞬にここへ来る。欄は読むだけでも tabindex を持つ）。
    if (editor.view.editable) editor.view.focus()
    else editor.view.dom.focus({ preventScroll: true })
  }
  const chain = () => editor.chain()
  // 今の選んだ所に、リンクを付けられるか（コードのかたまりの中などは、書式を持てない。Tiptap の操作は、そこでも
  // 成功と答え、リンクの無い文字だけが入るため。T2a-6 のレビュー）。選んでいるときは、範囲のどこかが持てればよい。
  const linkAllowedHere = (): boolean => {
    const { state } = editor
    const link = state.schema.marks.link
    if (!link) return false
    const { from, to, empty, $from } = state.selection
    if (empty) return $from.parent.type.allowsMarkType(link)
    let ok = false
    state.doc.nodesBetween(from, to, (node) => {
      if (ok) return false
      if (node.isTextblock && node.type.allowsMarkType(link)) ok = true
      return !ok
    })
    return ok
  }
  // biome-ignore lint/suspicious/noExplicitAny: Tiptap の chain の型は操作の組ごとに違う。このファイルの中だけに閉じる
  const build = (c: EditorCommand, base: any): any => {
    switch (c.type) {
      case 'bold':
        return base.toggleBold()
      case 'italic':
        return base.toggleItalic()
      case 'strike':
        return base.toggleStrike()
      case 'code':
        return base.toggleCode()
      case 'paragraph':
        return base.setParagraph()
      case 'heading':
        return base.toggleHeading({ level: c.level })
      case 'bulletList':
        return base.toggleBulletList()
      case 'orderedList':
        return base.toggleOrderedList()
      case 'taskList':
        return base.toggleTaskList()
      case 'blockquote':
        return base.toggleBlockquote()
      case 'codeBlock':
        return base.toggleCodeBlock()
      case 'horizontalRule':
        return base.setHorizontalRule()
      case 'hardBreak':
        return base.setHardBreak()
      case 'setLink':
        return base.extendMarkRange('link').setLink({ href: c.href })
      case 'unsetLink':
        return base.extendMarkRange('link').unsetLink()
      case 'insertTable':
        return base.insertTable({
          rows: Math.min(MAX_TABLE, Math.max(1, Math.floor(c.rows))),
          cols: Math.min(MAX_TABLE, Math.max(1, Math.floor(c.cols))),
          withHeaderRow: true,
        })
      case 'addRowBefore':
      case 'addRowAfter':
      case 'addColumnBefore':
      case 'addColumnAfter':
      case 'deleteRow':
      case 'deleteColumn':
      case 'deleteTable':
        return base[c.type]()
      case 'insertText':
        // HTML として読まない（文字のまま入れる）。
        return base.command(({ tr }: { tr: Transaction }) => {
          if (c.text.length === 0) return false
          tr.insertText(c.text)
          return true
        })
      case 'insertLink':
        // 文字のまま入れる（JSON の節で渡す。HTML として読まない）。入れた後は、リンクの外から打てるように、書式を外す。
        if (c.text.length === 0) return base.command(() => false)
        return base
          .insertContent({ type: 'text', text: c.text, marks: [{ type: 'link', attrs: { href: c.href } }] })
          .unsetMark('link')
      case 'insertImage':
        // 属性は ID と代替の文字だけ（ID の形は run が確かめた）。**選んでいる範囲は消さない・段落を割らない**:
        // 画像は上げ終わってから入るので、その間に人が選んだ文字を、画像で置き換えない。
        // - カーソルが空の段落にある: その段落を画像にする。
        // - 字のある段落の中（選んだ範囲があれば、その終わり）: その段落の後ろに入れる。
        // - 画像などのかたまりを選んでいる: その後ろに入れる。
        // その場所に画像を置けない（表のセルの中など）ときは、いちばん外のかたまりの後ろに入れる。
        return base.command(({ tr, state }: { tr: Transaction; state: EditorState }) => {
          const type = state.schema.nodes.image
          if (!type) return false
          const alt = c.alt ? [...c.alt].slice(0, MAX_ALT).join('') : null
          const node = type.create({ attachment: c.attachment.toLowerCase(), alt })
          const { $to } = tr.selection
          // その場所に、そのまま置けるときだけ置く（ProseMirror は、置けない所でも外へ動かして入れるので、先に確かめる）。
          const tryAt = (from: number, to: number): number | null => {
            const $from = tr.doc.resolve(from)
            const $end = tr.doc.resolve(to)
            if ($from.parent !== $end.parent) return null
            if (!$from.parent.canReplaceWith($from.index(), $end.index(), type)) return null
            tr.replaceWith(from, to, node)
            return from
          }
          let at: number | null = null
          if ($to.parent.isTextblock && $to.depth > 0) {
            if ($to.parent.content.size === 0 && tr.selection.empty) at = tryAt($to.before(), $to.after())
            else at = tryAt($to.after(), $to.after())
          } else {
            at = tryAt(tr.selection.to, tr.selection.to)
          }
          if (at === null && $to.depth > 0) at = tryAt($to.after(1), $to.after(1))
          if (at === null) return false
          // 画像の後ろに続きが無ければ、空の段落を足して、そこにカーソルを置く（画像を選んだままにすると、次に打った字で
          // 画像が置き換わるため）。
          const after = at + node.nodeSize
          const paragraph = state.schema.nodes.paragraph
          const $after = tr.doc.resolve(after)
          if (
            $after.nodeAfter === null &&
            paragraph &&
            $after.parent.canReplaceWith($after.index(), $after.index(), paragraph)
          ) {
            tr.insert(after, paragraph.create())
            tr.setSelection(TextSelection.create(tr.doc, after + 1))
            tr.scrollIntoView()
            return true
          }
          tr.setSelection(Selection.near(tr.doc.resolve(Math.min(after, tr.doc.content.size)), 1))
          tr.scrollIntoView()
          return true
        })
      case 'setImageAlt':
        return base.command(({ tr }: { tr: Transaction }) => {
          const sel = tr.selection
          if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'image') return false
          const trimmed = c.alt.trim()
          const alt = trimmed === '' ? null : [...trimmed].slice(0, MAX_ALT).join('')
          if (sel.node.attrs.alt === alt) return true
          tr.setNodeAttribute(sel.from, 'alt', alt)
          return true
        })
      case 'removeImages':
        return base.command(({ tr }: { tr: Transaction }) => {
          const id = c.attachment.toLowerCase()
          const found: { from: number; to: number }[] = []
          tr.doc.descendants((node, pos) => {
            if (node.type.name === 'image' && node.attrs.attachment === id)
              found.push({ from: pos, to: pos + node.nodeSize })
            return node.type.name !== 'image'
          })
          if (found.length === 0) return false
          for (const r of found.reverse()) tr.delete(r.from, r.to)
          return true
        })
      case 'insertMention':
      case 'insertDate':
        return base.command(({ tr, state }: { tr: Transaction; state: EditorState }) => {
          const type = c.type === 'insertMention' ? state.schema.nodes.mention : state.schema.nodes.date
          if (!type) return false
          const node = c.type === 'insertMention' ? type.create({ person: c.person }) : type.create({ date: c.date })
          const size = tr.doc.content.size
          const from = c.from ?? tr.selection.from
          const to = c.to ?? tr.selection.to
          if (from < 0 || to > size || from > to) return false
          const $from = tr.doc.resolve(from)
          if ($from.parent !== tr.doc.resolve(to).parent) return false
          if (!$from.parent.canReplaceWith($from.index(), tr.doc.resolve(to).index(), type)) return false
          tr.replaceWith(from, to, [node, state.schema.text(' ')])
          tr.setSelection(TextSelection.create(tr.doc, from + node.nodeSize + 1))
          tr.scrollIntoView()
          return true
        })
      case 'undo':
        return base.undo()
      case 'redo':
        return base.redo()
    }
  }

  const api: DocEditor = {
    run(command) {
      // 閲覧・コメントの人は、操作を通しても文書を変えられない。
      if (!editor.isEditable) return false
      if ((command.type === 'setLink' || command.type === 'insertLink') && !isSafeUrl(command.href)) return false
      if ((command.type === 'setLink' || command.type === 'insertLink') && !linkAllowedHere()) return false
      if (command.type === 'heading' && !HEADING_LEVELS.includes(command.level)) return false
      if (command.type === 'insertImage' && !isAttachmentId(command.attachment.toLowerCase())) return false
      if (command.type === 'removeImages' && !isAttachmentId(command.attachment.toLowerCase())) return false
      if (command.type === 'insertMention' && !isPersonId(command.person)) return false
      if (command.type === 'insertDate' && !isChipDate(command.date)) return false
      if ((command.type === 'insertMention' || command.type === 'insertDate') && editor.view.composing) return false
      if ((command.type === 'undo' || command.type === 'redo') && options.narrow) {
        const problem = narrowHistoryProblem(editor.state, command.type, options.narrow)
        if (problem) {
          queueMicrotask(() => emit(problem))
          return false
        }
      }
      refusedDeep = false
      const ok = Boolean(build(command, chain()).run())
      focusNow()
      // 入れ子の上限で通さなかった操作は、できなかったと答える。
      const refused = refusedDeep
      refusedDeep = false
      return ok && !refused
    },
    can(command) {
      if ((command.type === 'setLink' || command.type === 'insertLink') && !isSafeUrl(command.href)) return false
      if (command.type === 'insertImage' && !isAttachmentId(command.attachment.toLowerCase())) return false
      if (command.type === 'removeImages' && !isAttachmentId(command.attachment.toLowerCase())) return false
      if (!editor.isEditable) return false
      if ((command.type === 'setLink' || command.type === 'insertLink') && !linkAllowedHere()) return false
      return Boolean(build(command, editor.can().chain()).run())
    },
    isActive(query) {
      if (query.type === 'heading') return editor.isActive('heading', { level: query.level })
      return editor.isActive(query.type)
    },
    linkHref() {
      const href = editor.getAttributes('link').href
      return typeof href === 'string' ? href : null
    },
    selectedImage() {
      const sel = editor.state.selection
      if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'image') return null
      const { attachment, alt } = sel.node.attrs as { attachment?: unknown; alt?: unknown }
      return {
        attachment: typeof attachment === 'string' && isAttachmentId(attachment) ? attachment : null,
        alt: typeof alt === 'string' ? alt : null,
      }
    },
    hasSelection() {
      return !editor.state.selection.empty
    },
    selectionBox() {
      const { from, to, empty } = editor.state.selection
      if (empty) return null
      try {
        const a = editor.view.coordsAtPos(from)
        const b = editor.view.coordsAtPos(to)
        return {
          top: Math.min(a.top, b.top),
          bottom: Math.max(a.bottom, b.bottom),
          // 横は、選んだ範囲の始まり（2行にわたるときも、始まりの字の所に帯を置くため）。
          left: a.left,
          right: Math.max(a.right, b.right),
        }
      } catch {
        return null
      }
    },
    setEditable(next) {
      editable = next
      editor.setEditable(next)
    },
    setLabel(next) {
      if (next === label) return
      label = next
      // 属性は、描き直すたびに editorProps.attributes から読み直される。中身を変えずに描き直す。
      if (!editor.isDestroyed) editor.view.updateState(editor.view.state)
    },
    isEditable() {
      return editor.isEditable
    },
    isComposing() {
      return editor.view.composing
    },
    isEmpty() {
      return editor.isEmpty
    },
    flushInput() {
      // ProseMirror の DOM の見張り（公開の型に無い。版は package.json で固定。上げるたびに日本語入力の試しを回す）。
      // forceFlush は「後で読む」が予約されているときしか読まないので、flush で、まだ読んでいない DOM の変化と
      // 選択（Home などで動かしたカーソル。選択の変化は selectionchange で後から読まれる）を、今読む。
      if (editor.view.composing) return
      const observer = (editor.view as unknown as { domObserver?: { flush?: () => void } }).domObserver
      observer?.flush?.()
    },
    focus() {
      focusNow()
    },
    on(event, fn) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(fn)
      return () => set.delete(fn)
    },
    content() {
      return ((editor.getJSON() as DocNode).content ?? []) as DocNode[]
    },
    commentTarget() {
      const { state } = editor
      const { from, to, empty } = state.selection
      if (empty) return null
      const binding = bindingOf(state)
      if (!binding) return null
      const quote = state.doc.textBetween(from, to, '\n', ' ')
      if (quote.trim() === '') return null
      try {
        const anchor: CommentAnchor = {
          v: COMMENT_ANCHOR_VERSION,
          start: Y.relativePositionToJSON(startPosition(from, binding)),
          // 終わりは、範囲の最後の字に付ける（assoc -1。y-tiptap の既定）。後ろに打っても、範囲に入らない。
          end: Y.relativePositionToJSON(absolutePositionToRelativePosition(to, binding.type, binding.mapping as never)),
        }
        // JSON にしたものを、確かめの形にそろえる（ID の型の実体を、素の値にする）。
        const plain = JSON.parse(JSON.stringify(anchor)) as CommentAnchor
        if (!isCommentAnchor(plain)) return null
        return { anchor: plain, quote: quote.slice(0, 8000), blockId: blockIdAt(state.doc, from) }
      } catch {
        return null
      }
    },
    setCommentMarks(marks) {
      if (editor.isDestroyed) return
      const tr = editor.state.tr.setMeta(commentMarksKey, marks.slice()).setMeta('addToHistory', false)
      editor.view.dispatch(tr)
    },
    liveComments() {
      return liveIn(commentMarksKey.getState(editor.state)?.deco ?? DecorationSet.empty)
    },
    revealComment(id) {
      if (editor.isDestroyed) return false
      const deco = commentMarksKey.getState(editor.state)?.deco ?? DecorationSet.empty
      const hit = deco.find(undefined, undefined, (spec) => (spec as { threadId?: unknown }).threadId === id)
      if (hit.length === 0) return false
      const from = Math.min(...hit.map((d) => d.from))
      const to = Math.max(...hit.map((d) => d.to))
      const { state } = editor
      editor.view.dispatch(
        state.tr.setSelection(TextSelection.between(state.doc.resolve(from), state.doc.resolve(to))).scrollIntoView(),
      )
      return true
    },
    commentTops() {
      const tops = new Map<string, number>()
      if (editor.isDestroyed) return tops
      const deco = commentMarksKey.getState(editor.state)?.deco ?? DecorationSet.empty
      for (const d of deco.find()) {
        const id = (d.spec as { threadId?: unknown }).threadId
        // 装飾は位置の順に並ぶので、スレッドごとに最初の1つ（印の始まり）だけを測る。
        if (typeof id !== 'string' || d.to <= d.from || tops.has(id)) continue
        try {
          tops.set(id, editor.view.coordsAtPos(d.from, 1).top)
        } catch {
          // 描いていない所（測れない）は入れない。
        }
      }
      return tops
    },
    mentionQuery() {
      if (!chips || !editor.isEditable || editor.isDestroyed) return null
      return chipKey.getState(editor.state)?.query ?? null
    },
    mentionBox() {
      const q = api.mentionQuery()
      if (!q) return null
      try {
        const a = editor.view.coordsAtPos(q.from)
        return { top: a.top, bottom: a.bottom, left: a.left, right: a.right }
      } catch {
        return null
      }
    },
    refreshChips() {
      chips?.refresh()
    },
    refreshDiagrams() {
      diagrams?.registry.refresh()
    },
    destroy() {
      dom.removeEventListener('compositionstart', onStart)
      dom.removeEventListener('compositionend', onEnd)
      detachReadOnlyKeys()
      listeners.clear()
      editor.destroy()
    },
  }
  editorOf.set(api, editor)
  return api
}
