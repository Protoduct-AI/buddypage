// 文書の決まり（スキーマ）: 部屋（サーバー）と画面のエディターが共有する、Tiptap の拡張の並び（1つだけ）。
// このパッケージの中だけで使う。@app/editor の外は Tiptap を読み込まない。
//
// 許す中身（SPEC v05 T2a-1）: 段落、見出し、太字・斜体・取り消し線・コード、リンク、箇条書き・番号つき・
// チェックリスト、引用、コードブロック、表。ほかに、改行（Shift+Enter）、区切り線（エージェントは `---` をよく書き、
// 落とすと文の組み立てが崩れるため）、文字と文書の節。
// 表のセルには段落だけを入れる（リスト・コード・引用は入れない）: Markdown の表はブロックを持てないため。
// 画像は、その文書の添付の ID だけを指す（外の URL は持たない）。決まりの形だけを先に作った。入れる経路は T2a-7。
// わざと入れないもの: 下線（Markdown の形が無い）。
// Tiptap の有料（Pro）の拡張は使わない。
//
// 試作B（doc-agent-edit/src/adapters/tiptap-schema.ts）を元にした。
import { type AnyExtension, Extension, type Extensions, Node, mergeAttributes } from '@tiptap/core'
import Link from '@tiptap/extension-link'
import { Fragment, type Node as PMNode, Slice } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableCell, TableHeader, TableKit, TableRow } from '@tiptap/extension-table'
import { UniqueID } from '@tiptap/extension-unique-id'
import StarterKit from '@tiptap/starter-kit'
import { newBlockId } from './ids'
import { isSafeUrl } from './url'
import {
  HEADING_LEVELS,
  ID_TYPES,
  cleanMarkAttrs,
  cleanNodeAttrs,
  isAttachmentId,
  isChipDate,
  isPersonId,
  LINK_REL,
  linkRenderAttrs,
} from './rules'

export { BLOCK_TYPES, HEADING_LEVELS, ID_TYPES, MARK_TYPES, NODE_TYPES, SCHEMA_VERSION, UNIT_TYPES } from './rules'

/**
 * 貼り付けた・落とした HTML は、部屋が断る属性の値を持ちうる（リンクの class や target、`<ol start=-5>`、
 * `<td colspan=1000>`、変わったコードの言語）。文書に入る前に許す値にそろえる。断られた更新で、その人の編集が
 * 止まらないように。
 */
/** 貼り付けの検査（下の CleanPasted）。取り込み（import.ts。T2b-11）も、同じこれを通す。 */
export function cleanPasted(fragment: Fragment): Fragment {
  const out: PMNode[] = []
  fragment.forEach((node) => {
    const marks = node.marks.flatMap((m) => {
      const attrs = cleanMarkAttrs(m.type.name, m.attrs as Record<string, unknown>)
      return attrs ? [m.type.create(attrs)] : []
    })
    if (node.isText) out.push(node.type.schema.text(node.text!, marks))
    // 添付を指さない画像は入れない（外の URL の画像は、そもそも画像として読まない。下の ImageBlock）。
    else if (node.type.name === 'image' && !isAttachmentId(node.attrs.attachment)) return
    // 形の合わないチップは入れない（部屋が断るため）。
    else if (node.type.name === 'mention' && !isPersonId(node.attrs.person)) return
    else if (node.type.name === 'date' && !isChipDate(node.attrs.date)) return
    else
      out.push(
        node.type.create(
          cleanNodeAttrs(node.type.name, node.attrs as Record<string, unknown>),
          cleanPasted(node.content),
          marks,
        ),
      )
  })
  return Fragment.from(out)
}

const CleanPasted = Extension.create({
  name: 'cleanPasted',
  addProseMirrorPlugins() {
    const clean = cleanPasted
    return [
      new Plugin({
        key: new PluginKey('cleanPasted'),
        props: { transformPasted: (slice) => new Slice(clean(slice.content), slice.openStart, slice.openEnd) },
      }),
    ]
  },
})

/**
 * 画像（添付だけを指す）。外の URL を持つ属性（src）は無い。画面で描くときは data-attachment だけを出し、実際の
 * 画像の URL は、添付の経路を知る画面（T2a-7）が付ける。貼り付けた `<img src=…>` は画像にしない
 * （data-attachment を持つ img だけを読む）。自作（Tiptap の Image 拡張は src を持つので使わない）。
 */
const ImageBlock = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      attachment: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-attachment'),
        renderHTML: (attrs) => (isAttachmentId(attrs.attachment) ? { 'data-attachment': attrs.attachment } : {}),
      },
      alt: {
        default: null,
        parseHTML: (el) => el.getAttribute('alt'),
        renderHTML: (attrs) => (typeof attrs.alt === 'string' ? { alt: attrs.alt } : {}),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'img[data-attachment]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(HTMLAttributes)]
  },
})

/**
 * メンションのチップ（T2b-7）。持つのは人の ID だけ（名前は持たない。読むときに、今見られる人の分だけ引く）。
 * HTML で描くときは、名前を入れずに `@` だけを書く（画面は、名前を差す描き方を別に持つ。browser.ts の chips）。
 * 貼り付けた HTML からは、`span[data-mention]` の ID の形が合うものだけを読む。
 */
const MentionChip = Node.create({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      person: {
        default: null,
        parseHTML: (el) => {
          const v = el.getAttribute('data-mention')
          return isPersonId(v) ? v : null
        },
        renderHTML: (attrs) => (isPersonId(attrs.person) ? { 'data-mention': attrs.person } : {}),
      },
    }
  },
  parseHTML() {
    return [
      { tag: 'span[data-mention]', getAttrs: (el) => (isPersonId(el.getAttribute('data-mention')) ? null : false) },
    ]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'chip chip-mention' }), '@']
  },
  renderText() {
    return '@'
  },
})

/** 日付のチップ（T2b-7）。`YYYY-MM-DD` の日だけ（時刻・時差なし）。描く言葉は、見る人の言葉で画面が決める。 */
const DateChip = Node.create({
  name: 'date',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      date: {
        default: null,
        parseHTML: (el) => {
          const v = el.getAttribute('data-date')
          return isChipDate(v) ? v : null
        },
        renderHTML: (attrs) => (isChipDate(attrs.date) ? { 'data-date': attrs.date } : {}),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-date]', getAttrs: (el) => (isChipDate(el.getAttribute('data-date')) ? null : false) }]
  },
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'chip chip-date' }), String(node.attrs.date ?? '')]
  },
  renderText({ node }) {
    return String(node.attrs.date ?? '')
  },
})

/**
 * リンク。描くときの属性は linkRenderAttrs だけで決める（文書の rel・target・class の値は使わない。外へのリンクには
 * rel="noopener noreferrer …" を必ず付ける）。HTML から読むときも、href と title だけを読む。
 */
const SafeLink = Link.extend({
  addAttributes() {
    return {
      href: { default: null, parseHTML: (el) => el.getAttribute('href') },
      target: { default: '_blank', parseHTML: () => '_blank' },
      rel: { default: LINK_REL, parseHTML: () => LINK_REL },
      class: { default: null, parseHTML: () => null },
      title: { default: null, parseHTML: (el) => el.getAttribute('title') || null },
    }
  },
  renderHTML({ mark }) {
    return ['a', linkRenderAttrs(mark.attrs.href, mark.attrs.title), 0]
  },
})

export interface SchemaOptions {
  /**
   * エディターの中で、新しい節に ID を付ける（UniqueID）。画面では true。サーバーは切って、自分で ID を付ける。
   * どちらでも、ほかの人から届いた ID は書き換えない（下の filterTransaction）。
   */
  assignIds?: boolean
  /**
   * UniqueID が、取引がほかの人から届いたもの（Yjs の同期）かを知るために呼ぶ。そういう取引には ID を付けない:
   * 節を作った人がもう付けている。2人が同じ節を直すと、取り合いになる。
   */
  isRemote?: (tr: unknown) => boolean
  /** 文書の決まりを変えない、ほかの拡張（同時編集、カーソル、空の欄の案内など）。 */
  extra?: AnyExtension[]
  /**
   * チェックリストの箱の、読み上げの名前（画面の言葉で作る）。`text` は項目の文字（空のこともある）。
   * 無ければ Tiptap の既定（英語の「Task item checkbox for …」）。文書の決まりは変えない。
   */
  checkboxLabel?: (text: string, checked: boolean) => string
}

export function extensions(options: SchemaOptions = {}): Extensions {
  const isRemote = options.isRemote
  return [
    StarterKit.configure({
      // 同時編集では、取り消しは Collaboration の側が持つ。
      undoRedo: false,
      // 最後に空の段落を足す機能は、足した段落が、その人が次に編集するまで1つの画面の中にだけある（試作B の記録）。
      trailingNode: false,
      underline: false,
      link: false,
      heading: { levels: [...HEADING_LEVELS] },
    }),
    SafeLink.configure({
      // 部屋と同じ決まり（url.ts）。Tiptap の既定は ftp: や相対の URL も通すので、そのままだと部屋がその人の
      // 編集を断り、編集が止まる。
      isAllowedUri: (url: string) => isSafeUrl(url),
      protocols: [],
      defaultProtocol: 'https',
      openOnClick: false,
    }),
    ImageBlock,
    MentionChip,
    DateChip,
    TableKit.configure({ table: { resizable: false }, tableRow: false, tableCell: false, tableHeader: false }),
    TableRow.extend({ content: '(tableCell | tableHeader)+' }),
    TableCell.extend({ content: 'paragraph+' }),
    TableHeader.extend({ content: 'paragraph+' }),
    TaskList,
    TaskItem.configure({
      nested: true,
      ...(options.checkboxLabel
        ? {
            a11y: {
              checkboxLabel: (node: { textContent: string }, checked: boolean) =>
                (options.checkboxLabel as NonNullable<SchemaOptions['checkboxLabel']>)(node.textContent, checked),
            },
          }
        : {}),
    }),
    UniqueID.configure({
      types: ID_TYPES,
      generateID: () => newBlockId(),
      ...(options.assignIds === false ? { updateDocument: false } : {}),
      ...(isRemote ? { filterTransaction: (tr: unknown) => !isRemote(tr) } : {}),
    }),
    CleanPasted,
    ...(options.extra ?? []),
  ]
}
