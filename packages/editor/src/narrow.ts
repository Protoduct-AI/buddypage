// 欄を狭める（`DocEditorOptions.narrow`。スライドの欄。TL-4）。決まりの中身（schema・検査・Markdown）は変えず、
// **手元の編集だけ**を、呼ぶ側の決まり（`allowsChild`・`allowsMark`・数・字数）に合わせる。
//
// 部屋は、欄の決まりに合わない更新を断り、その接続を閉じる（手元の文を失う）。だから、画面で先に止める:
//   1. 貼り付け（transformPasted）: 置けない節は、中の文字を段落に直して入れる（見出し・引用・コードのかたまり・表のセル
//      → 段落）。中身の無い部品（区切り線・画像）は落とす。使えない書式は外す。数の上限（題は1つ）を越える分は、1つの
//      段落に空白でつなぐ。外したものがあれば `narrowed` を知らせる。
//   2. 手元の取引の見張り（filterTransaction）: 置けない節・使えない書式の数、いちばん上の階のブロックの数、字数が、
//      取引の前より増えて上限を越える取引は通さない（`notAllowed`・`tooLong`）。数えるのは文書の全体（欄は 5,000 字まで
//      なので軽い）。**増えたときだけ**止めるので、相手が入れた置けない部品や、ほかの仕組みが足す取引（ブロックの ID を
//      付けるものなど）は止まらない。**相手から届いた取引と、Yjs から描き直す取引は、見ない**（止めると、文書が部屋と
//      ずれる。同時の編集で数が上限を越えることは起こりうる）。
//   3. **日本語入力の変換中は、止めない**（途中で取引を止めると、入力が壊れる。SPEC v07 5.5 の L9 (4)）。変換の始めの
//      文書を覚え、確定した後に見て、越えていれば、**その人がその入力で変えた所だけ**を戻して知らせる（L13。TF-3）。
//      自分の分は Yjs の項目で追う（入力の間の自分の取引を、専用の Y.UndoManager に1つにまとめる）。相手の取引が間に
//      届いても、項目は動かないので追える（y-tiptap は相手の更新を「文書全体の置き換え」の取引で当てるので、ProseMirror
//      の位置の写しでは追えない）。戻すのは、その UndoManager の取り消し（自分が足した項目を消し、自分が消した項目を
//      足し直す）。**相手の項目は消さない**: 先に写しの文書で試し、相手の項目が1つでも消えるなら戻さない。
//      戻すのは、自分の分だけで決まりを越えるとき（始めの文書に自分の分を足したもので数える）。相手の字と合わさって
//      越えただけなら戻さない（部屋の判定に任せる。部屋が断れば、未送信の字は「保存できなかった文字」に出る）。
//      迷ったら戻さない（追えない、写しで試せない、など）。戻した自分の字は `onRevert` で渡す（画面が知らせに入れる）。
//   4. 入力の決まり・貼り付けの決まり（`# ` → 見出しなど）は、置ける部品のものだけを生かす（narrowRules）。止めるだけだと、
//      打った字が消えるため。
// 字数は、呼ぶ側の関数（`chars`。スライドは部屋と同じ `slotChars`）で数える（L9 (5)）。
import { Fragment, type Mark, type Node as PMNode, type Schema, Slice } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type { DocNode } from './types'
import { ySyncPluginKey, yUndoPluginKey, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import * as Y from 'yjs'

export interface EditorNarrow {
  allowsChild(ancestors: readonly string[], child: string): boolean
  allowsMark(mark: string): boolean
  maxBlocks?: number
  maxChars?: number
  /** 字数の数え方（中身の素の JSON）。無ければ narrowChars（コードポイント＋改行1字）。 */
  chars?(nodes: DocNode[]): number
  /**
   * 中身まるごとの形の問題の数（スライドの本文の表の大きさ・グラフの数・グラフでないコードの塊。`@app/slides` の
   * slotShapeOver。TQ-12）。増えて 0 を越える手元の取引は通さない（`notAllowed`）。数えるのは、`shapeNodes` の種類の節が
   * 文書にあるときだけ（打つたびに素の JSON を作らない）。
   */
  shape?(nodes: DocNode[]): number
  /** `shape` が見る節の種類（無ければ、いつも数える）。 */
  shapeNodes?: readonly string[]
}

type Emit = (event: 'narrowed' | 'notAllowed' | 'tooLong') => void

/** 入力の決まり・貼り付けの決まりを持つ部品の拡張の名前（節・書式の名前と同じ）。 */
const RULE_EXTENSIONS = [
  'heading',
  'blockquote',
  'codeBlock',
  'bulletList',
  'orderedList',
  'taskList',
  'taskItem',
  'horizontalRule',
  'image',
] as const
const RULE_MARKS = ['bold', 'italic', 'strike', 'code', 'link'] as const

/** Tiptap の `enableInputRules`・`enablePasteRules` に渡す、生かす拡張の名前。 */
export function narrowRules(narrow: EditorNarrow): { enableInputRules: string[]; enablePasteRules: string[] } {
  const on: string[] = []
  for (const name of RULE_EXTENSIONS) if (narrow.allowsChild([], name)) on.push(name)
  for (const name of RULE_MARKS) if (narrow.allowsMark(name)) on.push(name)
  return { enableInputRules: on, enablePasteRules: on }
}

/** 欄の字数（コードポイント。hardBreak は1字）。`@app/slides` の slotChars と同じ数え方。 */
export function narrowChars(doc: PMNode): number {
  let n = 0
  doc.descendants((node) => {
    if (node.isText) {
      for (const _ of node.text ?? '') n++
    } else if (node.type.name === 'hardBreak') n++
    return true
  })
  return n
}

const marksOk = (narrow: EditorNarrow, marks: readonly Mark[]) => marks.every((m) => narrow.allowsMark(m.type.name))

/** 置けない節と、使えない書式の数（文書の全体）。 */
export function narrowViolations(doc: PMNode, narrow: EditorNarrow): number {
  let n = 0
  const walk = (node: PMNode, ancestors: string[]) => {
    node.forEach((child) => {
      if (!narrow.allowsChild(ancestors, child.isText ? 'text' : child.type.name)) n++
      if (!marksOk(narrow, child.marks)) n++
      if (!child.isLeaf) walk(child, [...ancestors, child.type.name])
    })
  }
  walk(doc, [])
  return n
}

/** 字数（呼ぶ側の数え方）。中身の大きさが上限より小さければ、数えずに越えないと分かる（1字は大きさ1以上）。 */
function charsOver(doc: PMNode, narrow: EditorNarrow): number | null {
  if (narrow.maxChars === undefined) return null
  if (doc.content.size <= narrow.maxChars) return null
  return narrow.chars ? narrow.chars((doc.toJSON().content ?? []) as DocNode[]) : narrowChars(doc)
}

export type NarrowProblem = 'notAllowed' | 'tooLong' | null

/** 形の問題の数（`shape` が無い・見る種類の節が無ければ 0）。 */
export function narrowShape(doc: PMNode, narrow: EditorNarrow): number {
  if (!narrow.shape) return 0
  const kinds = narrow.shapeNodes
  if (kinds) {
    let found = false
    doc.descendants((node) => {
      if (found) return false
      if (kinds.includes(node.type.name)) found = true
      return !found
    })
    if (!found) return 0
  }
  return narrow.shape((doc.toJSON().content ?? []) as DocNode[])
}

/** before → after で、決まりの外へ増えたか。 */
export function narrowProblem(before: PMNode, after: PMNode, narrow: EditorNarrow): NarrowProblem {
  if (after === before) return null
  const v = narrowViolations(after, narrow)
  if (v > 0 && v > narrowViolations(before, narrow)) return 'notAllowed'
  if (narrow.maxBlocks !== undefined && after.childCount > narrow.maxBlocks && after.childCount > before.childCount)
    return 'notAllowed'
  if (narrow.shape) {
    const s = narrowShape(after, narrow)
    if (s > 0 && s > narrowShape(before, narrow)) return 'notAllowed'
  }
  const c = charsOver(after, narrow)
  if (c !== null && c > (narrow.maxChars as number)) {
    const b = charsOver(before, narrow) ?? 0
    if (c > b) return 'tooLong'
  }
  return null
}

/** 中の文字だけを、使える書式で（置けない節の中身を段落に直すとき）。 */
function inlineOf(node: PMNode, narrow: EditorNarrow, schema: Schema, ancestors: string[]): PMNode[] {
  const out: PMNode[] = []
  node.descendants((child) => {
    if (child.isText) {
      const marks = child.marks.filter((m) => narrow.allowsMark(m.type.name))
      out.push(schema.text(child.text ?? '', marks))
      return false
    }
    if (child.type.name === 'hardBreak') {
      out.push(narrow.allowsChild([...ancestors, 'paragraph'], 'hardBreak') ? child : schema.text(' '))
      return false
    }
    return true
  })
  return out
}

/** 貼る中身を、置ける形に直す。直したら changed を立てる。 */
function cleanFragment(
  fragment: Fragment,
  ancestors: string[],
  narrow: EditorNarrow,
  schema: Schema,
  flag: { changed: boolean },
): PMNode[] {
  const out: PMNode[] = []
  const paragraph = schema.nodes.paragraph
  fragment.forEach((node) => {
    const name = node.isText ? 'text' : node.type.name
    if (narrow.allowsChild(ancestors, name)) {
      if (node.isText) {
        const marks = node.marks.filter((m) => narrow.allowsMark(m.type.name))
        if (marks.length !== node.marks.length) flag.changed = true
        out.push(marks.length === node.marks.length ? node : node.mark(marks))
        return
      }
      if (node.isLeaf) {
        out.push(node)
        return
      }
      const kids = cleanFragment(node.content, [...ancestors, name], narrow, schema, flag)
      try {
        const made = node.type.createChecked(node.attrs, kids, node.marks)
        out.push(made)
      } catch {
        // 中身を直したら、その節の形に合わなくなった（空のリストなど）。中の文字だけを段落で残す。
        flag.changed = true
        out.push(...asParagraphs(node, ancestors, narrow, schema))
      }
      return
    }
    flag.changed = true
    if (node.isTextblock) {
      if (paragraph && narrow.allowsChild(ancestors, 'paragraph'))
        out.push(paragraph.create(null, inlineOf(node, narrow, schema, ancestors)))
      return
    }
    if (node.isLeaf || node.isInline) {
      // 置けない一つ物（区切り線・画像・置けない改行）。文の中の改行は空白にする。
      if (node.type.name === 'hardBreak') out.push(schema.text(' '))
      return
    }
    // 包む部品（引用・表・チェックリストなど）: 中身を、同じ階に出して直す。
    out.push(...asParagraphs(node, ancestors, narrow, schema))
  })
  return out
}

/** 節の中のかたまりを、段落の並びにする。 */
function asParagraphs(node: PMNode, ancestors: string[], narrow: EditorNarrow, schema: Schema): PMNode[] {
  const paragraph = schema.nodes.paragraph
  if (!paragraph || !narrow.allowsChild(ancestors, 'paragraph')) return []
  const out: PMNode[] = []
  node.descendants((child) => {
    if (child.isTextblock) {
      out.push(paragraph.create(null, inlineOf(child, narrow, schema, ancestors)))
      return false
    }
    return true
  })
  return out
}

/** 貼り付けの中身を狭める。直さなくてよければ、元のまま返す。 */
export function narrowSlice(slice: Slice, narrow: EditorNarrow, schema: Schema): { slice: Slice; changed: boolean } {
  const flag = { changed: false }
  let nodes = cleanFragment(slice.content, [], narrow, schema, flag)
  const paragraph = schema.nodes.paragraph
  // 文の中だけの貼り付け（段落の中で写した字）は、段落に包まず、そのまま文として入れる。
  if (nodes.length > 0 && nodes.every((n) => n.isInline)) {
    if (!flag.changed) return { slice, changed: false }
    return { slice: new Slice(Fragment.from(nodes), 0, 0), changed: true }
  }
  // 段落の外に文が出ている（直した結果）は、段落に包む。
  if (paragraph && nodes.some((n) => n.isInline)) {
    const grouped: PMNode[] = []
    let run: PMNode[] = []
    const flush = () => {
      if (run.length) grouped.push(paragraph.create(null, run))
      run = []
    }
    for (const n of nodes) {
      if (n.isInline) run.push(n)
      else {
        flush()
        grouped.push(n)
      }
    }
    flush()
    nodes = grouped
    flag.changed = true
  }
  if (narrow.maxBlocks !== undefined && nodes.length > narrow.maxBlocks && paragraph) {
    // 題の欄（1つだけ）: 文を空白でつないで、1つの段落にする。
    const keep = nodes.slice(0, narrow.maxBlocks - 1)
    const rest = nodes.slice(narrow.maxBlocks - 1)
    const inline: PMNode[] = []
    rest.forEach((n, i) => {
      if (i > 0 && inline.length) inline.push(schema.text(' '))
      n.forEach((c) => {
        if (c.isInline) inline.push(c)
      })
    })
    nodes = [...keep, paragraph.create(null, inline)]
    flag.changed = true
  }
  if (!flag.changed) return { slice, changed: false }
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  const openStart = first?.isTextblock && slice.openStart > 0 ? 1 : 0
  const openEnd = last?.isTextblock && slice.openEnd > 0 ? 1 : 0
  return { slice: new Slice(Fragment.from(nodes), openStart, openEnd), changed: true }
}

// ---- 取り消し・やり直し（コードレビュー TL-4 の1往復め（中））---------------------------------------------------------
// 欄の取り消しは、Y.UndoManager が Yjs を直に戻し、その写しが ProseMirror の取引になるだけなので、取引の見張りでは止められない
// （止めると、文書が Yjs とずれる）。だから、行う前に、戻る中身を数える: 取り消しの1つ分（stack item）は、`deletions` を
// 生き返らせ、`insertions` を消す。この欄の文字（ContentString のコードポイントと hardBreak）と、欄の根の直下のブロックの数を、
// 生き返る分から消える分を引いて数え、今の数に足すと上限を越えて増えるなら、行わない。数え方は部屋の slotChars と同じ
// （文字はコードポイント、hardBreak は1字）。範囲の端で項目が分かれていないときは、多めに数える（止める側に倒す）。

/** Yjs の DeleteSet（公開の型に名前が無い）。クライアント → 消した範囲。 */
type DeleteSetLike = { clients: Map<number, { clock: number; len: number }[]> }
interface StackItemLike {
  insertions: DeleteSetLike
  deletions: DeleteSetLike
}
interface UndoManagerLike {
  doc: Y.Doc
  scope: Y.AbstractType<unknown>[]
  undoStack: StackItemLike[]
  redoStack: StackItemLike[]
}

function itemChars(item: Y.Item): number {
  const c = item.content
  if (c instanceof Y.ContentString) return [...c.str].length
  if (c instanceof Y.ContentType && c.type instanceof Y.XmlElement && c.type.nodeName === 'hardBreak') return 1
  return 0
}

/** DeleteSet の項目のうち、今 `deleted` がその値で、欄の中にあるものの字数と、欄の根の直下のブロックの数。 */
function countIn(um: UndoManagerLike, ds: DeleteSetLike, deleted: boolean): { chars: number; blocks: number } {
  let chars = 0
  let blocks = 0
  const store = (um.doc as unknown as { store: { clients: Map<number, (Y.Item | Y.GC)[]> } }).store
  ds.clients.forEach((ranges, client) => {
    const structs = store.clients.get(client)
    if (!structs) return
    for (const r of ranges) {
      let i: number
      try {
        i = Y.findIndexSS(structs as never, r.clock)
      } catch {
        continue
      }
      for (; i < structs.length; i++) {
        const s = structs[i]!
        if (s.id.clock >= r.clock + r.len) break
        if (!(s instanceof Y.Item) || s.deleted !== deleted) continue
        const inScope = um.scope.some((t) => Y.isParentOf(t as never, s))
        if (!inScope) continue
        chars += itemChars(s)
        if (um.scope.includes(s.parent as Y.AbstractType<unknown>) && s.content instanceof Y.ContentType) blocks++
      }
    }
  })
  return { chars, blocks }
}

/**
 * 取り消し（`undo`）・やり直し（`redo`）を行うと、欄の決まりの外へ増えるか。増えるなら、その理由。数える前提が崩れている
 * （取り消しの仕組みが無い、など）ときは null（行う。部屋が最後の守り）。
 */
export function narrowHistoryProblem(state: EditorState, which: 'undo' | 'redo', narrow: EditorNarrow): NarrowProblem {
  const um = (yUndoPluginKey.getState(state) as { undoManager?: UndoManagerLike } | undefined)?.undoManager
  if (!um) return null
  const stack = which === 'undo' ? um.undoStack : um.redoStack
  const item = stack[stack.length - 1]
  if (!item) return null
  const back = countIn(um, item.deletions, true)
  const gone = countIn(um, item.insertions, false)
  if (narrow.maxChars !== undefined && back.chars > gone.chars) {
    const now = narrow.chars ? narrow.chars((state.doc.toJSON().content ?? []) as DocNode[]) : narrowChars(state.doc)
    if (now + back.chars - gone.chars > narrow.maxChars) return 'tooLong'
  }
  if (narrow.maxBlocks !== undefined && back.blocks > gone.blocks) {
    if (state.doc.childCount + back.blocks - gone.blocks > narrow.maxBlocks) return 'notAllowed'
  }
  return null
}

const fromYjs = (tr: Transaction) => tr.getMeta(ySyncPluginKey) !== undefined
const narrowKey = new PluginKey('narrow')

// ---- 日本語入力の後に戻す（L13。TF-3）---------------------------------------------------------------------------------

/** 入力の間の、自分の分を追うもの。 */
interface CompositionTrack {
  doc: Y.Doc
  type: Y.XmlFragment
  um: Y.UndoManager
  /** 入力の間に、相手の更新（手元で作っていない取引）が届いたか。 */
  remote: boolean
  /** 自分の取引を、その入力の分として数えるか（確定の後は止める。コードレビュー TF-3 の1往復め（軽））。 */
  capturing: boolean
  off(): void
}

function startTrack(state: EditorState): CompositionTrack | null {
  const sync = ySyncPluginKey.getState(state) as { doc?: Y.Doc; type?: Y.XmlFragment } | undefined
  const doc = sync?.doc
  const type = sync?.type
  if (!doc || !type || type.doc !== doc) return null
  try {
    // PM → Yjs の書き込み（origin が ySyncPluginKey）だけを、時間で分けずに1つにまとめる。相手の更新・取り消しは入らない。
    const track = { doc, type, remote: false, capturing: true, off: () => {} } as CompositionTrack
    track.um = new Y.UndoManager(type, {
      trackedOrigins: new Set([ySyncPluginKey]),
      captureTimeout: 2 ** 31,
      captureTransaction: () => track.capturing,
    })
    const onTransaction = (tr: Y.Transaction) => {
      if (!tr.local) track.remote = true
    }
    doc.on('afterTransaction', onTransaction)
    track.off = () => doc.off('afterTransaction', onTransaction)
    return track
  } catch {
    return null
  }
}

function stopTrack(track: CompositionTrack | null) {
  try {
    track?.off()
    track?.um.destroy()
  } catch {
    // 消す途中の失敗は、動きに関わらない。
  }
}

/** ほかの人（`skip` に無い接続）の、消えている範囲（比べるための文字列）。 */
function othersDeleted(doc: Y.Doc, skip: Set<number>): string {
  const ds = Y.createDeleteSetFromStructStore(doc.store) as unknown as DeleteSetLike
  const out: string[] = []
  for (const [client, ranges] of [...ds.clients.entries()].sort((a, b) => a[0] - b[0])) {
    if (skip.has(client)) continue
    out.push(`${client}:${ranges.map((r) => `${r.clock}+${r.len}`).join(',')}`)
  }
  return out.join(';')
}

/** 根の型の名前（写しの文書で同じ型を開くため）。根でなければ null。 */
function rootName(doc: Y.Doc, type: Y.AbstractType<unknown>): string | null {
  if (type._item !== null) return null
  for (const [name, t] of doc.share) if (t === type) return name
  return null
}

export interface RevertPlan {
  /** 戻した後の文書（写しで試した結果）。 */
  reverted: PMNode
  /** 戻すと消える、自分が打った字（打った順。段落の間は改行）。 */
  text: string
}

/**
 * 自分の分（`stack` の1つ）を戻した結果を、写しの文書で試す。相手の項目が1つでも消える、写しで試せない、などのときは
 * null（戻さない）。
 */
function planRevert(track: CompositionTrack, schema: Schema): RevertPlan | null {
  const { doc, type, um } = track
  if (um.undoStack.length !== 1) return null
  const item = um.undoStack[0] as unknown as StackItemLike
  const me = doc.clientID
  // 自分が足した項目は、自分の接続のものだけのはず（違えば、追えていない）。
  for (const client of item.insertions.clients.keys()) if (client !== me) return null
  // 入力の間に、自分の取引が相手の項目を消していたら、戻さない（相手の字を選んで打ち替えた、または y-tiptap が段落の文を
  // 「消して自分の項目で作り直した」: 2人が同時に空の段落に打つと起きる。作り直した字は自分の項目になるので、戻すと
  // 相手の字が消える）。
  for (const [client, ranges] of item.deletions.clients) if (client !== me && ranges.length > 0) return null
  // 戻すのは、自分が足した項目を消すことだけ（仕様設計の答え。L13 (2) の足し）。入力の間に、前からあった自分の字を
  // 消していて（選んで置き換えた、など）、相手の更新が届いていたら、戻さない: 消した字を入れ直すと、相手も同じ字を
  // 消していたときに、字が生き返る・重なる。相手の更新が届いていなければ、入れ直してよい。
  if (track.remote) {
    const insertions = item.insertions as unknown as Parameters<typeof Y.isDeleted>[0]
    for (const ranges of item.deletions.clients.values()) {
      for (const r of ranges) {
        for (let c = r.clock; c < r.clock + r.len; c++) if (!Y.isDeleted(insertions, Y.createID(me, c))) return null
      }
    }
  }
  // 本物の文書で、取り消し・やり直しの跡（redone）がある項目は、写しでは同じに動かない。
  const store = (doc as unknown as { store: { clients: Map<number, (Y.Item | Y.GC)[]> } }).store
  const mine = store.clients.get(me) ?? []
  for (const ranges of item.insertions.clients.values()) {
    for (const r of ranges) {
      for (const s of mine) {
        if (s.id.clock + s.length <= r.clock || s.id.clock >= r.clock + r.len) continue
        if (s instanceof Y.Item && s.redone !== null) return null
      }
    }
  }
  const name = rootName(doc, type as unknown as Y.AbstractType<unknown>)
  if (name === null) return null
  // gc を切る: 本物の文書では、消えた項目の中身を UndoManager が残している。写しで gc が走ると、消えた字が中身の無い
  // 項目になり、取り消しで戻らない（戻した後の字数が本物と違い、自分の分を多く数える。コードレビュー TF-3 の1往復め（中））。
  const copy = new Y.Doc({ gc: false })
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
    const copyType = copy.getXmlFragment(name)
    const skip = new Set([me, copy.clientID])
    const beforeOthers = othersDeleted(copy, skip)
    const beforeDs = Y.createDeleteSetFromStructStore(copy.store)
    const copyUm = new Y.UndoManager(copyType, { trackedOrigins: new Set() })
    copyUm.undoStack.push({ insertions: item.insertions, deletions: item.deletions, meta: new Map() } as never)
    copyUm.undo()
    copyUm.destroy()
    // 相手の字には触らない（L13 (1)）。
    if (othersDeleted(copy, skip) !== beforeOthers) return null
    const afterDs = Y.createDeleteSetFromStructStore(copy.store)
    // 戻すと消える自分の字（打った順）。
    const parts: string[] = []
    const copyMine = (copy.store as unknown as { clients: Map<number, (Y.Item | Y.GC)[]> }).clients.get(me) ?? []
    for (const s of copyMine) {
      if (!(s instanceof Y.Item)) continue
      if (s.content instanceof Y.ContentString) {
        let at = s.id.clock
        for (const ch of s.content.str) {
          const id = Y.createID(me, at)
          if (Y.isDeleted(afterDs, id) && !Y.isDeleted(beforeDs, id)) {
            // その入力の外の自分の字（確定の後に、作った段落に打った字など）まで消えるなら、戻さない。
            if (!Y.isDeleted(item.insertions as never, id)) return null
            parts.push(ch)
          }
          at += ch.length
        }
      } else if (
        s.content instanceof Y.ContentType &&
        Y.isDeleted(afterDs, s.id) &&
        !Y.isDeleted(beforeDs, s.id) &&
        parts.length > 0 &&
        parts.at(-1) !== '\n'
      ) {
        parts.push('\n')
      }
    }
    const reverted = yXmlFragmentToProseMirrorRootNode(copyType as never, schema) as PMNode
    return { reverted, text: parts.join('').trim() }
  } catch {
    return null
  } finally {
    copy.destroy()
  }
}

/** 字数（全部を数える）。 */
function countChars(doc: PMNode, narrow: EditorNarrow): number {
  return narrow.chars ? narrow.chars((doc.toJSON().content ?? []) as DocNode[]) : narrowChars(doc)
}

/**
 * 自分の分だけで、決まりを越えるか（L13 (2)）。数はどれも足し算で数えられるので、「始めの文書 ＋ 自分の分」を、
 * 始め ＋（今 − 戻した後）で数える。越えるなら、その理由。
 */
export function ownProblem(start: PMNode, now: PMNode, reverted: PMNode, narrow: EditorNarrow): NarrowProblem {
  const vNow = narrowViolations(now, narrow)
  if (vNow > 0 && vNow > narrowViolations(reverted, narrow)) return 'notAllowed'
  if (
    narrow.maxBlocks !== undefined &&
    now.childCount > reverted.childCount &&
    start.childCount + now.childCount - reverted.childCount > narrow.maxBlocks
  )
    return 'notAllowed'
  if (narrow.maxChars !== undefined) {
    const added = countChars(now, narrow) - countChars(reverted, narrow)
    if (added > 0 && countChars(start, narrow) + added > narrow.maxChars) return 'tooLong'
  }
  return null
}

/** `refused` は、通さなかったときにすぐ呼ぶ（操作 `run` が「できなかった」と答えるため）。`onRevert` は、日本語入力の後に
 * 戻した自分の字（空でないとき）。`beforeCheck` は、戻すかを見る直前に呼ぶ（ためた相手の更新を、ここで当ててもらう）。 */
export function narrowPlugin(
  narrow: EditorNarrow,
  isRemote: (tr: Transaction) => boolean,
  emit: Emit,
  refused: () => void,
  onRevert?: (text: string) => void,
  beforeCheck?: () => void,
): Plugin {
  /** 変換の始めの文書（変換中だけ）。 */
  let composeStart: PMNode | null = null
  /** 変換の間の、自分の分（追えないときは null）。 */
  let track: CompositionTrack | null = null
  let view: EditorView | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 確定の後に、自分の取引を数えるのを止める時計。 */
  let capture: ReturnType<typeof setTimeout> | undefined

  /**
   * 変換が終わった後: 始めの文書と比べて越えていれば、自分がその入力で変えた所だけを戻す（L13）。戻すのは、自分の分
   * だけで越えるときで、相手の項目に触らないと写しで確かめられたときだけ。戻さないときは何もしない（部屋が決める）。
   */
  const afterComposition = (state: EditorState) => {
    const start = composeStart
    const t = track
    composeStart = null
    track = null
    try {
      if (!start || !t) return
      if (!narrowProblem(start, state.doc, narrow)) return
      const sync = ySyncPluginKey.getState(state) as { doc?: Y.Doc; type?: Y.XmlFragment } | undefined
      if (sync?.doc !== t.doc || sync?.type !== t.type) return
      const plan = planRevert(t, state.schema)
      if (!plan) return
      const problem = ownProblem(start, state.doc, plan.reverted, narrow)
      if (!problem) return
      t.um.undo()
      queueMicrotask(() => {
        emit(problem)
        if (plan.text) onRevert?.(plan.text)
      })
    } catch {
      // 迷ったら戻さない。
    } finally {
      stopTrack(t)
    }
  }

  const settle = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      const v = view
      if (!v || v.isDestroyed || !composeStart) return
      if (v.composing) {
        settle()
        return
      }
      // 変換の間に守りがためた相手の更新を、先に当てる（当てた分は相手の取引として届き、remote が立つ。写しにも相手の
      // 字が入る）。当てた後の文書で見る。後に当たると、remote が立たないまま決め、相手が消した字を生き返らせる
      // （コードレビュー TF-3 の2往復め（中））。
      try {
        beforeCheck?.()
      } catch {
        // 当てられなかった: 下で、追いが壊れていないかを見る。
      }
      if (v.isDestroyed || !composeStart || v.composing) {
        if (v.composing) settle()
        return
      }
      afterComposition(v.state)
    }, 40)
  }

  return new Plugin({
    key: narrowKey,
    view: (editorView) => {
      view = editorView
      const dom = editorView.dom
      const onStart = () => {
        if (capture !== undefined) clearTimeout(capture)
        capture = undefined
        if (composeStart !== null) {
          // 見る前に次の入力が始まった（Firefox は1字ごとに確定する）: 同じ入力として、追い続ける。
          if (track) track.capturing = true
          return
        }
        composeStart = editorView.state.doc
        stopTrack(track)
        track = startTrack(editorView.state)
      }
      // 確定の後に打った字は、その入力の分に数えない。確定の字を ProseMirror が書き込むのは、compositionend の後
      // （20 ms ほどまで）のことがあるので、25 ms 後に止める。その前でも、変換でないキーが押されたら止める。
      const stopCapture = () => {
        if (capture !== undefined) clearTimeout(capture)
        capture = undefined
        if (track && !editorView.composing) track.capturing = false
      }
      const onKey = (event: KeyboardEvent) => {
        if (composeStart !== null && !event.isComposing && event.keyCode !== 229) stopCapture()
      }
      // 終わりの知らせが来ない（変換中に焦点を外した）ときも、外れた時に見る。
      const onEnd = () => {
        if (composeStart === null) return
        if (capture !== undefined) clearTimeout(capture)
        capture = setTimeout(stopCapture, 25)
        settle()
      }
      dom.addEventListener('compositionstart', onStart)
      dom.addEventListener('compositionend', onEnd)
      dom.addEventListener('blur', onEnd)
      dom.addEventListener('keydown', onKey, true)
      return {
        destroy: () => {
          dom.removeEventListener('compositionstart', onStart)
          dom.removeEventListener('compositionend', onEnd)
          dom.removeEventListener('blur', onEnd)
          dom.removeEventListener('keydown', onKey, true)
          if (capture !== undefined) clearTimeout(capture)
          if (timer !== undefined) clearTimeout(timer)
          stopTrack(track)
          track = null
          view = null
        },
      }
    },
    props: {
      transformPasted: (slice, v) => {
        const { slice: next, changed } = narrowSlice(slice, narrow, v.state.schema)
        if (changed) queueMicrotask(() => emit('narrowed'))
        return next
      },
    },
    filterTransaction: (tr, state) => {
      if (isRemote(tr) || fromYjs(tr)) return true
      // 変換中は、置けない部品・ブロックの数では止めない（確定の後に見る）。**字数の上限を越える分だけは、変換中でも止める**:
      // 手元の変更はすぐ部屋へ送られ、部屋は上限を越える更新を断って接続を閉じ、手元の文を捨てるため（変換の途中を
      // 止めるより、失うものが大きい）。
      if (view?.composing || composeStart !== null) {
        if (!tr.docChanged || narrow.maxChars === undefined) return true
        const c = charsOver(tr.doc, narrow)
        if (c === null || c <= narrow.maxChars || c <= (charsOver(state.doc, narrow) ?? 0)) return true
        refused()
        queueMicrotask(() => emit('tooLong'))
        return false
      }
      // 選んでいないときの書式（次に打つ字に付く書式）も、使えないものは置かせない（置くと、次に打った字が全部止まる）。
      if (tr.storedMarksSet && tr.storedMarks && !marksOk(narrow, tr.storedMarks)) {
        refused()
        queueMicrotask(() => emit('notAllowed'))
        return false
      }
      if (!tr.docChanged) return true
      const problem = narrowProblem(state.doc, tr.doc, narrow)
      if (!problem) return true
      refused()
      queueMicrotask(() => emit(problem))
      return false
    },
  })
}
