// 画面のエディター（このパッケージの裏）。画面は createDocEditor と下の操作だけを使い、Tiptap を読み込まない。
// DOM が要る（"@app/editor/browser" から読み込む。サーバーからは読み込まない）。
//
// ここでしないこと（T2a-5 の画面の仕事）: 部屋の通信の受け口での日本語入力の守り、大きい文書の扱い、道具の帯。
// 守りに要るものだけを渡す: isComposing()、flushInput() と、変換・フォーカスの出来事。
// 入れ子の深さ（MAX_DEPTH）を超える手元の編集は、エディターが通さない（部屋は、超える更新を断るため。T2a-5）。
import { Editor, Extension } from '@tiptap/core'
import Collaboration, { isChangeOrigin } from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { GapCursor } from '@tiptap/pm/gapcursor'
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
import { newBlockId } from './ids'
import { MAX_DEPTH } from './validate'
import { type EditorNarrow, narrowHistoryProblem, narrowPlugin, narrowProblem, narrowRules } from './narrow'
import { tabBody } from './tabs'
import type { DocNode } from './types'
import { ID_TYPES, isAttachmentId, isChipDate, isGalleryColumns, isPersonId, MAX_ALT } from './rules'
import {
  calloutAt,
  calloutFromEnter,
  calloutToQuote,
  convertQuote,
  galleryFull,
  galleryOfSelection,
  joinWithNext,
  moveInGallery,
  quoteMarkerKind,
  setCallout,
  setGalleryColumns,
  setImageCaption,
  unsetCallout,
  unwrapGallery,
  wrapImagesInGallery,
} from './rich-commands'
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
    /**
     * 囲みの種類の名前（TE-1。`note` などを、見る人の言語で）。囲みの左上に絵と一緒に出し、読み上げでも読まれる。
     * 無ければ英語の名前（Note など）。
     */
    callout?(kind: string): string
    /**
     * 「囲みに変える」の小さなボタンの名前（TE-3。頭が `[!NOTE]` などの引用の前に、打てるときだけ出す）。`kind` は印の種類。
     * 無ければ英語。
     */
    convertQuote?(kind: string): string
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
  /**
   * 言語つきのコードの塊を、文ごと1つの取引で入れる（TQ-12。スライドの本文のグラフ: 言語 `chart`）。いちばん外のブロックの
   * 後ろに入れる（カーソルが空の段落なら、その段落を置き換える）。後ろに続きが無ければ空の段落を足して、カーソルをそこへ。
   * 言語は英小文字・数字・`-` だけ、文は空でないこと（違えば false）。
   */
  | { type: 'insertCodeBlock'; language: string; source: string }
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
  /**
   * 表の中のカーソルを、表のすぐ後ろへ出す（TQ-12。表の中の Tab は次の升へ動くので、キーボードだけの人が欄の外へ Tab で
   * 出られるように）。文書は変えない（後ろに段落が無ければ、表の後ろの隙間のカーソル）。表の中でなければ false。
   */
  | { type: 'leaveTable' }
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
  /**
   * 囲み（TE-3。rich-commands.ts）。`setCallout`: 囲みの中なら種類を変える、引用の中ならその引用を囲みにする（頭の
   * `[!NOTE]` の印は消す）、ほかは選んだブロックを包む（表のセルの中は不可）。`unsetCallout`: 囲みを外す。
   * `calloutToQuote`: 引用にする。
   */
  | { type: 'setCallout'; kind: string }
  | { type: 'unsetCallout' | 'calloutToQuote' }
  /** 選んでいる画像のキャプション（TE-3）。空なら外す。 */
  | { type: 'setImageCaption'; caption: string }
  /**
   * 画像の横並び（TE-3）。`joinGallery`: 選んだ画像を次の画像と並べる。`unwrapGallery`: 並びをほどく。`galleryColumns`:
   * 列の数（2〜6 か null＝自動）。`moveInGallery`: 選んだ画像を前（-1）・後ろ（1）へ。`wrapGallery`: ID が `blocks` の
   * 続けて入れた画像を、並びにまとめる（「画像の並び」で何枚か選んだとき）。
   */
  | { type: 'joinGallery' | 'unwrapGallery' }
  | { type: 'galleryColumns'; columns: number | null }
  | { type: 'moveInGallery'; dir: -1 | 1 }
  | { type: 'wrapGallery'; blocks: string[] }

/**
 * 画像を入れる所（`imageSpot()`）。`block` はブロックの ID。`replace` は、そのブロックが空の段落で、カーソルだけが
 * あったとき（その段落を画像にする。打たれて空でなくなっていたら、後ろに入れる）。
 */
export interface ImageSpot {
  block: string
  replace: boolean
}

/** 選んでいる画像（T2b-5）。 */
export interface SelectedImage {
  /** 画像のブロックの ID（同じ画像を選んでいるかを比べる。無ければ null）。 */
  block: string | null
  /** 添付の ID（形が合わなければ null）。 */
  attachment: string | null
  alt: string | null
  /** キャプション（TE-3）。 */
  caption: string | null
  /** 並びの中なら、その並びの様子（TE-3）。`columns` は決めた列の数（null は自動）。 */
  gallery: { index: number; count: number; columns: number | null } | null
}

/** 選んだ所で「入っている」状態（押されたボタンの表示用）。 */
export type ActiveQuery =
  | { type: 'bold' | 'italic' | 'strike' | 'code' | 'link' }
  | { type: 'paragraph' | 'bulletList' | 'orderedList' | 'taskList' | 'blockquote' | 'codeBlock' | 'table' | 'callout' }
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
  /** 囲みの頭（種類の名前）を押した（TE-3）。カーソルはその囲みの中に置いてある。画面は種類のメニューを開く。 */
  | 'calloutMenu'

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
  /** カーソルのある囲みの種類（囲みの外なら null。TE-3）。 */
  calloutKind(): string | null
  /** 選んだ所のリンクの URL（あれば）。 */
  linkHref(): string | null
  /** 画像を1つ選んでいれば、その画像（T2b-5）。読むだけでも答える。 */
  selectedImage(): SelectedImage | null
  /**
   * 今の選んだ所を、画像を入れる所として覚える（何枚かまとめて上げるとき。2026-12-06 の直し）。ブロックの ID で持つので、
   * 上げている間に人が打っても、ほかの人の変更が届いても、同じブロックを指す。ID のあるブロックに居なければ null。
   */
  imageSpot(): ImageSpot | null
  /**
   * `spot` の所に画像を入れ、次の画像を入れる所（今入れた画像のすぐ後ろ）を返す。入れられなければ null（`spot` は
   * そのまま使える。失敗した1枚を飛ばして詰めるため）。`spot` が null か、そのブロックがもう無ければ、今の選んだ所に
   * 入れる（`insertImage` と同じ）。人のカーソルは、まだ `spot` のブロックに居るときだけ画像の後ろへ動かす（ほかの所で
   * 打っているカーソルを動かさない）。決まりは `run({ type: 'insertImage' })` と同じ（ID の形、読むだけの人）。
   */
  insertImageAt(spot: ImageSpot | null, attachment: string, alt?: string): ImageSpot | null
  /**
   * 文字を選んでいるときの、その範囲の画面の上の位置（浮く帯を置くため。T2a-6）。選んでいない（カーソルだけ）、
   * または位置を測れないときは null。
   */
  selectionBox(): SelectionBox | null
  /** 文字を選んでいるか（カーソルだけなら false）。位置を測れなくても答える。 */
  hasSelection(): boolean
  /**
   * 本文の中の要素（押したリンクなど）の範囲を選ぶ。焦点は動かさない（スマホでキーボードを出さないため。2026-12-11）。
   * 本文の外の要素なら false。
   */
  selectElement(element: Element): boolean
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

/** その ID の節と位置（無ければ null）。 */
function findBlock(doc: PMNode, id: string): { node: PMNode; pos: number } | null {
  let found: { node: PMNode; pos: number } | null = null
  doc.descendants((node, pos) => {
    if (found) return false
    if (node.attrs.id === id) {
      found = { node, pos }
      return false
    }
    return true
  })
  return found
}

/** 選んだ所のブロックの ID: 選んでいる節（画像など）か、選んだ範囲の終わりを含む字のかたまり。 */
function selectionBlock(sel: Selection): string | null {
  if (sel instanceof NodeSelection) return typeof sel.node.attrs.id === 'string' ? sel.node.attrs.id : null
  const { parent } = sel.$to
  return parent.isTextblock && typeof parent.attrs.id === 'string' ? parent.attrs.id : null
}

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

/** 囲みの種類の、英語の名前（`labels.callout` が無いとき）。 */
const CALLOUT_NAMES: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

/**
 * 囲みの描き方（TE-1）。左上に、絵（飾り。読み上げない）と種類の名前を出す。名前は文書に入れない（見る人の言語で）。
 * 中身は、その下の欄（contentDOM）。種類を変える道具は段2（TE-3）。
 */
function calloutNodeView(label: (kind: string) => string, onHead: (view: EditorView, pos: number) => void) {
  return (node: PMNode, view: EditorView, getPos: () => number | undefined): NodeView => {
    const dom = document.createElement('div')
    dom.className = 'doc-callout'
    dom.setAttribute('role', 'note')
    const head = document.createElement('div')
    head.className = 'doc-callout-head'
    head.contentEditable = 'false'
    const icon = document.createElement('span')
    icon.className = 'doc-callout-icon'
    icon.setAttribute('aria-hidden', 'true')
    const name = document.createElement('span')
    name.className = 'doc-callout-name'
    head.append(icon, name)
    const body = document.createElement('div')
    body.className = 'doc-callout-body'
    dom.append(head, body)
    // 頭を押すと、種類のメニュー（TE-3。画面が開く）。打てるときだけ。キーボードでは道具の帯の「囲み」から同じことができる。
    head.addEventListener('mousedown', (event) => {
      if (!view.editable || event.button !== 0) return
      event.preventDefault()
      const pos = getPos()
      if (typeof pos === 'number') onHead(view, pos)
    })
    const show = (next: PMNode) => {
      const kind = typeof next.attrs.kind === 'string' && next.attrs.kind in CALLOUT_NAMES ? next.attrs.kind : 'note'
      dom.dataset.callout = kind
      name.textContent = label(kind)
    }
    show(node)
    return {
      dom,
      contentDOM: body,
      update(next) {
        if (next.type !== node.type) return false
        show(next)
        return true
      },
      // 頭（名前と絵）の中の変化は、文書の変更ではない。
      ignoreMutation: (m) => head.contains(m.target as Node),
    }
  }
}

/**
 * 「囲みに変える」（TE-3。SPEC 4.1 前の文書の直し）: 1つ目の段落が `[!NOTE]` などで始まる引用の頭に、小さなボタンを置く。
 * 打てる画面にだけ見せる（CSS）。押すと印の文字を除いて囲みにする（1回の取引。取り消せる）。ボタンは本文の外の飾り（文書には入らない）。
 */
function convertQuotePlugin(label: (kind: string) => string): Plugin {
  return new Plugin<DecorationSet | null>({
    key: new PluginKey('convertQuote'),
    // 印のある引用を探すのは、中身が変わった時だけ（カーソルを動かすだけの取引では、前の答えを使う）。
    state: {
      init: (_, state) => convertButtons(state.doc, label),
      apply: (tr, old) => (tr.docChanged ? convertButtons(tr.doc, label) : old),
    },
    props: {
      decorations(state) {
        return this.getState(state) ?? null
      },
    },
  })
}

function convertButtons(doc: PMNode, label: (kind: string) => string): DecorationSet | null {
  const found: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'blockquote') {
      const kind = quoteMarkerKind(node)
      if (kind) {
        found.push(
          Decoration.widget(pos + 1, (view, getPos) => convertButton(view, getPos, kind, label(kind)), {
            side: -1,
            key: `convert-${kind}`,
            ignoreSelection: true,
            stopEvent: () => true,
          }),
        )
      }
    }
    return node.isBlock && !node.isTextblock
  })
  return found.length > 0 ? DecorationSet.create(doc, found) : null
}

function convertButton(view: EditorView, getPos: () => number | undefined, kind: string, text: string): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'doc-convert-quote'
  wrap.contentEditable = 'false'
  wrap.dataset.kind = kind
  // 打てない画面では CSS で隠す（`.ProseMirror[contenteditable="false"]`。打てる・打てないは後から変わるため）。
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'doc-convert-quote-button'
  button.textContent = text
  button.addEventListener('mousedown', (event) => event.preventDefault())
  button.addEventListener('click', () => {
    const at = getPos()
    if (typeof at !== 'number' || !view.editable) return
    const tr = view.state.tr
    if (convertQuote(tr, at - 1)) view.dispatch(tr.scrollIntoView())
    view.focus()
  })
  wrap.append(button)
  return wrap
}

/**
 * 空のタブを開いただけでは書かない（TQ-12）。UniqueID は、最初の同期の取引で ID の無い節に ID を付ける。タブが空だと、
 * 付く先はエディターが仮に置いた空の段落だけで、ID が付くと同期がそれを部屋に書く（スライドの空のノートの欄を開くたびに
 * 書きかけができ、版が増える）。タブが空の間は、その ID 付けの取引だけを通さず、この画面で最初に打った取引の後に付ける。
 */
function emptyTabStaysEmptyPlugin(fragment: Y.XmlFragment, isRemote: (tr: Transaction) => boolean): Plugin {
  let held = false
  return new Plugin({
    key: new PluginKey('emptyTabStaysEmpty'),
    filterTransaction: (tr) => {
      if (tr.getMeta('__uniqueIDTransaction') !== true || fragment.length > 0) return true
      held = true
      return false
    },
    appendTransaction: (trs, _old, state) => {
      if (!held || !trs.some((tr) => tr.docChanged && !isRemote(tr))) return null
      held = false
      const tr = state.tr
      state.doc.descendants((node, pos) => {
        if (ID_TYPES.includes(node.type.name) && node.attrs.id == null)
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, id: newBlockId() })
      })
      // 打った変更と同じ取り消しの一歩にする（addToHistory=false にすると、y-tiptap が打った分ごと履歴から外す）。
      return tr.steps.length > 0 ? tr : null
    },
  })
}

/**
 * 並びの片づけ（TE-1。SPEC_doc_rich_v01 5.1）: 自分の編集が触った並びだけを見て、空になった並びを消し、1枚だけの並びを
 * ふつうの画像に戻す。相手の編集（Yjs から来た取引）と、自分の編集が触っていない並びには当てない: 2人が同時に戻すと
 * 画像が2つになるため（相手が残した1枚の並びは、そのまま。決まりに合い、読む側は1枚をふつうの画像として描く）。
 * 自分の取り消し・やり直しも Yjs から来るので、片づけない。
 * 残るリスク: 戻す時に、同じ瞬間に相手がその並びに足した画像やキャプションの変更は、戻した後の画像には入らない。また、
 * 2人が同時に、同じ2枚の並びから別々の画像を消すと、2人とも「1枚の並び」を見て戻すので、合わせると並びは空になり、戻した
 * 画像が2つ残る（消したはずの画像が戻る。どちらも決まりに合い、文書は壊れない。人が見て消し直す）。
 */
function galleryTidyPlugin(isRemote: (tr: Transaction) => boolean): Plugin {
  return new Plugin({
    key: new PluginKey('galleryTidy'),
    appendTransaction: (trs, _old, state) => {
      // 自分の取引が変えた範囲（最後の文書の位置に直したもの）。
      const ranges: [number, number][] = []
      trs.forEach((tr, i) => {
        if (!tr.docChanged || isRemote(tr)) return
        tr.mapping.maps.forEach((map, j) => {
          map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
            let from = newStart
            let to = newEnd
            for (let k = j + 1; k < tr.mapping.maps.length; k++) {
              from = tr.mapping.maps[k]!.map(from, -1)
              to = tr.mapping.maps[k]!.map(to, 1)
            }
            for (let m = i + 1; m < trs.length; m++) {
              from = trs[m]!.mapping.map(from, -1)
              to = trs[m]!.mapping.map(to, 1)
            }
            ranges.push([from, to])
          })
        })
      })
      if (ranges.length === 0) return null
      const found = new Map<number, PMNode>()
      const size = state.doc.content.size
      for (const [a, b] of ranges) {
        const from = Math.max(0, Math.min(a, size))
        const to = Math.max(from, Math.min(b, size))
        // 範囲を包む並び（中の画像を消した・足した）。
        const $from = state.doc.resolve(from)
        for (let d = $from.depth; d > 0; d--) {
          const node = $from.node(d)
          if (node.type.name === 'gallery') {
            if (node.childCount <= 1) found.set($from.before(d), node)
            break
          }
        }
        // 範囲の中の並び（文字の塊の中には、もぐらない）。
        if (to > from) {
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (node.type.name === 'gallery') {
              if (node.childCount <= 1) found.set(pos, node)
              return false
            }
            return !node.isTextblock
          })
        }
      }
      if (found.size === 0) return null
      const tr = state.tr
      for (const pos of [...found.keys()].sort((x, y) => y - x)) {
        const node = found.get(pos)!
        if (node.childCount === 0) tr.delete(pos, pos + node.nodeSize)
        else tr.replaceWith(pos, pos + node.nodeSize, node.child(0))
      }
      return tr.docChanged ? tr : null
    },
  })
}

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
    const broken = document.createElement('div')
    broken.className = 'doc-image-broken'
    // キャプション（TE-1）: 文字としてだけ描く（HTML にしない）。無ければ置かない。
    const caption = document.createElement('figcaption')
    caption.className = 'doc-image-caption'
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
      const text = typeof next.attrs.caption === 'string' ? next.attrs.caption : ''
      if (text) {
        caption.textContent = text
        if (!caption.isConnected) dom.append(caption)
      } else caption.remove()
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
  const calloutLabel = options.labels?.callout ?? ((kind: string) => CALLOUT_NAMES[kind] ?? kind)
  const convertLabel =
    options.labels?.convertQuote ?? ((kind: string) => `Make this a ${CALLOUT_NAMES[kind] ?? kind} callout`)
  // 囲みの頭を押した: カーソルを囲みの中身の頭に置いて、画面に知らせる。
  const openCalloutMenu = (view: EditorView, pos: number) => {
    const node = view.state.doc.nodeAt(pos)
    if (node?.type.name !== 'callout') return
    const sel = Selection.findFrom(view.state.doc.resolve(pos + 1), 1, true)
    if (sel) view.dispatch(view.state.tr.setSelection(sel))
    emit('calloutMenu')
  }
  const extra = [
    // 囲み（TE-1）: 種類の名前と絵を、見る人の言語で描く。
    Extension.create({
      name: 'calloutView',
      addProseMirrorPlugins: () => [
        new Plugin({
          key: new PluginKey('calloutView'),
          props: { nodeViews: { callout: calloutNodeView(calloutLabel, openCalloutMenu) } },
        }),
        convertQuotePlugin(convertLabel),
      ],
      // 引用の1つ目の段落に `[!NOTE]` などだけを打って Enter: 引用が囲みになる（TE-3）。
      addKeyboardShortcuts: () => ({
        Enter: ({ editor: ed }) => ed.isEditable && ed.commands.command(({ tr }) => calloutFromEnter(tr)),
      }),
    }),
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
      name: 'galleryTidy',
      addProseMirrorPlugins: () => [galleryTidyPlugin((tr) => isRemote(tr))],
    }),
    Extension.create({
      name: 'emptyTabStaysEmpty',
      addProseMirrorPlugins: () => [
        emptyTabStaysEmptyPlugin(tabBody(options.doc, options.tabId), (tr) => isRemote(tr)),
      ],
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
  // insertImageAt が、insertImage の間だけ渡す値（覚えた所）と、入れた画像の位置。
  let imageSpotNow: ImageSpot | null = null
  let insertedAt: number | null = null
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
      case 'insertCodeBlock':
        return base.command(({ tr, state }: { tr: Transaction; state: EditorState }) => {
          const type = state.schema.nodes.codeBlock
          const paragraph = state.schema.nodes.paragraph
          if (!type || !paragraph || c.source.length === 0 || !/^[a-z0-9-]{1,40}$/.test(c.language)) return false
          const node = type.create({ language: c.language }, state.schema.text(c.source))
          const { $to } = tr.selection
          let at: number
          if ($to.depth === 0) {
            at = tr.selection.to
            if (!tr.doc.canReplaceWith($to.index(), $to.index(), type)) return false
            tr.insert(at, node)
          } else {
            const top = $to.before(1)
            const end = $to.after(1)
            const block = tr.doc.nodeAt(top)
            if (block?.type === paragraph && block.content.size === 0 && tr.selection.empty) {
              tr.replaceWith(top, end, node)
              at = top
            } else {
              tr.insert(end, node)
              at = end
            }
          }
          const after = at + node.nodeSize
          if (tr.doc.resolve(after).nodeAfter === null) tr.insert(after, paragraph.create())
          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(after + 1, tr.doc.content.size))))
          return true
        })
      case 'addRowBefore':
      case 'addRowAfter':
      case 'addColumnBefore':
      case 'addColumnAfter':
      case 'deleteRow':
      case 'deleteColumn':
      case 'deleteTable':
        return base[c.type]()
      case 'leaveTable':
        return base.command(({ tr }: { tr: Transaction }) => {
          const { $head } = tr.selection
          for (let d = $head.depth; d > 0; d--) {
            if ($head.node(d).type.name !== 'table') continue
            const $after = tr.doc.resolve($head.after(d))
            const next = Selection.findFrom($after, 1, true)
            tr.setSelection(next ?? new GapCursor($after))
            return true
          }
          return false
        })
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
            // 表のセルにも置ける（TE-1。セルの中身は段落か画像）。満ちた並び（24 枚）には入れない（並びの後ろに入れる）。
            if (galleryFull($from.parent)) return null
            if (!$from.parent.canReplaceWith($from.index(), $end.index(), type)) return null
            tr.replaceWith(from, to, node)
            return from
          }
          let at: number | null = null
          // 覚えた所（insertImageAt）。そのブロックが残っていれば、その所に入れる。無くなっていれば、今の選んだ所。
          const spot = imageSpotNow ? findBlock(tr.doc, imageSpotNow.block) : null
          // 人のカーソルを画像の後ろへ動かすか: 覚えた所を使わないとき（今までどおり）と、カーソルがまだそのブロックに
          // 居るときだけ。ほかの所で打っているカーソルは動かさない（取引の写し替えで、同じ字の間に残る）。
          const follow = !spot || selectionBlock(tr.selection) === imageSpotNow?.block
          if (spot) {
            const end = spot.pos + spot.node.nodeSize
            if (imageSpotNow?.replace && spot.node.isTextblock && spot.node.content.size === 0)
              at = tryAt(spot.pos, end)
            if (at === null) at = tryAt(end, end)
            // 入らなければ、内から外へ、包む節の後ろを順に試す（囲みの中の満ちた並びなら、並びの後ろで、囲みの中に残る）。
            const $spot = tr.doc.resolve(spot.pos)
            for (let d = $spot.depth; at === null && d > 0; d--) at = tryAt($spot.after(d), $spot.after(d))
          } else if ($to.parent.isTextblock && $to.depth > 0) {
            if ($to.parent.content.size === 0 && tr.selection.empty) at = tryAt($to.before(), $to.after())
            else at = tryAt($to.after(), $to.after())
          } else {
            at = tryAt(tr.selection.to, tr.selection.to)
            // 満ちた並びの中の画像を選んでいた: その並びの後ろ。
            if (at === null && $to.parent.type.name === 'gallery' && $to.depth > 0) at = tryAt($to.after(), $to.after())
          }
          if (at === null && !spot && $to.depth > 0) at = tryAt($to.after(1), $to.after(1))
          if (at === null) return false
          // insertImageAt が、入れた画像の ID（UniqueID が取引の後に付ける）を読む所。後の段落の足しは、この前を動かさない。
          insertedAt = at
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
            if (!follow) return true
            tr.setSelection(TextSelection.create(tr.doc, after + 1))
            tr.scrollIntoView()
            return true
          }
          if (!follow) return true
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
      case 'setCallout':
        return base.command(({ tr }: { tr: Transaction }) => setCallout(tr, c.kind))
      case 'unsetCallout':
        return base.command(({ tr }: { tr: Transaction }) => unsetCallout(tr))
      case 'calloutToQuote':
        return base.command(({ tr }: { tr: Transaction }) => calloutToQuote(tr))
      case 'setImageCaption':
        return base.command(({ tr }: { tr: Transaction }) => setImageCaption(tr, c.caption))
      case 'joinGallery':
        return base.command(({ tr }: { tr: Transaction }) => joinWithNext(tr))
      case 'unwrapGallery':
        return base.command(({ tr }: { tr: Transaction }) => unwrapGallery(tr))
      case 'galleryColumns':
        return base.command(({ tr }: { tr: Transaction }) => setGalleryColumns(tr, c.columns))
      case 'moveInGallery':
        return base.command(({ tr }: { tr: Transaction }) => moveInGallery(tr, c.dir))
      case 'wrapGallery':
        return base.command(({ tr }: { tr: Transaction }) => wrapImagesInGallery(tr, c.blocks))
      case 'undo':
        return base.undo()
      case 'redo':
        return base.redo()
    }
  }

  /** 取引を作るだけで当てずに、狭めの決まりの外へ増えないかを見る（`can` 用）。作れなければ false。 */
  const narrowDryRun = (command: EditorCommand): boolean => {
    const narrow = options.narrow
    if (!narrow) return true
    try {
      const tr = editor.state.tr
      // 始めの取引を渡した chain は、当てない（Tiptap の CommandManager。dispatch はあるので、取引は作られる）。
      const manager = (
        editor as unknown as { commandManager: { createChain(tr: Transaction, dispatch: boolean): unknown } }
      ).commandManager
      if (!build(command, manager.createChain(tr, true)).run()) return false
      if (!tr.docChanged) return true
      return narrowProblem(editor.state.doc, tr.doc, narrow) === null
    } catch {
      return true
    }
  }

  const api: DocEditor = {
    imageSpot() {
      const sel = editor.state.selection
      const block = selectionBlock(sel)
      if (!block) return null
      const { parent } = sel.$to
      const replace = !(sel instanceof NodeSelection) && sel.empty && parent.isTextblock && parent.content.size === 0
      return { block, replace }
    },
    insertImageAt(spot, attachment, alt) {
      imageSpotNow = spot
      insertedAt = null
      try {
        if (!api.run({ type: 'insertImage', attachment, ...(alt === undefined ? {} : { alt }) })) return null
        const node = insertedAt === null ? null : editor.state.doc.nodeAt(insertedAt)
        const id = node?.type.name === 'image' ? node.attrs.id : null
        // ID が読めなければ（起きない道）、空の ID を返す。次の画像は今のカーソルの所に入る（imageSpot() を返しても同じ）。
        // 後ろに字のある段落が続くときは、その段落の後ろに入り、並びは保てない。守るなら insertedAt の位置を覚える形が要る。
        return { block: typeof id === 'string' ? id : '', replace: false }
      } finally {
        imageSpotNow = null
        insertedAt = null
      }
    },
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
      if (!build(command, editor.can().chain()).run()) return false
      // 狭めた欄（narrow）: 実際に作った取引が、決まりの外へ増やすなら、押せない（表の9行め・2つめのグラフなど。TQ-12）。
      // 取り消し・やり直しは、行う時に数える（narrowHistoryProblem）。
      if (options.narrow && command.type !== 'undo' && command.type !== 'redo') return narrowDryRun(command)
      return true
    },
    isActive(query) {
      if (query.type === 'heading') return editor.isActive('heading', { level: query.level })
      return editor.isActive(query.type)
    },
    calloutKind() {
      const found = calloutAt(editor.state.selection)
      const kind = found?.node.attrs.kind
      return typeof kind === 'string' ? kind : null
    },
    linkHref() {
      const href = editor.getAttributes('link').href
      return typeof href === 'string' ? href : null
    },
    selectedImage() {
      const sel = editor.state.selection
      if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'image') return null
      const { id, attachment, alt, caption } = sel.node.attrs as {
        id?: unknown
        attachment?: unknown
        alt?: unknown
        caption?: unknown
      }
      const g = galleryOfSelection(sel)
      return {
        block: typeof id === 'string' && id ? id : null,
        attachment: typeof attachment === 'string' && isAttachmentId(attachment) ? attachment : null,
        alt: typeof alt === 'string' ? alt : null,
        caption: typeof caption === 'string' ? caption : null,
        gallery: g
          ? {
              index: g.index,
              count: g.node.childCount,
              columns: isGalleryColumns(g.node.attrs.columns) ? g.node.attrs.columns : null,
            }
          : null,
      }
    },
    hasSelection() {
      return !editor.state.selection.empty
    },
    selectElement(element) {
      if (editor.isDestroyed || !editor.view.dom.contains(element) || element === editor.view.dom) return false
      try {
        const from = editor.view.posAtDOM(element, 0)
        const to = editor.view.posAtDOM(element, element.childNodes.length)
        if (from >= to) return false
        const { doc } = editor.state
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, from, to)))
        return true
      } catch {
        return false
      }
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
