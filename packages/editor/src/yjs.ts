// Yjs の中の文書を、画面のエディター（y-tiptap）と同じ形で読み書きする。サーバーでも動く（DOM を使わない）。
//   タブの本文 = Y.XmlFragment。節 = Y.XmlElement（nodeName が種類、属性が attrs）。
//   文字 = Y.XmlText。書式は、書式の名前をキーにした文字の属性（例 { bold: {} }）。同じ種類の書式が重なるとき、
//   y-tiptap は2つめを「名前--ハッシュ」にする。
//
// 試作B（doc-agent-edit/src/adapters/tiptap.ts）から移した: ブロックと単位の ID、ID を目印にしたリストと表の
// 差分、単位の操作。Markdown の部分は ./markdown に替えた。
import { prosemirrorJSONToYXmlFragment, updateYFragment } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { newBlockId } from './ids'
import { parseMarkdown, serializeMarkdown } from './markdown'
import { assignIds, blockKind, carriesId, pmSchema, unitKind } from './model'
import { listTabs, tabBody } from './tabs'
import type { BlockKind, DocNode, UnitKind } from './types'
import { isSafeUrl } from './url'

/** 同じ書式が続く文字のかたまり。attrs は、y-tiptap が Yjs に書く形の書式。 */
export interface Run {
  text: string
  attrs: Record<string, unknown>
}

/** ブロックの中の、ID を持つ単位（リストの項目、チェックリストの項目、表のセル）。 */
export interface UnitRef {
  id: string | null
  unit: Y.XmlElement
  kind: UnitKind
}

const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'codeBlock'])
const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])
/** 差分を取るとき、子（項目・行・セル）を ID で合わせる入れ物。 */
const KEYED = new Set(['bulletList', 'orderedList', 'taskList', 'table', 'tableRow'])

function pm(node: DocNode) {
  const n = pmSchema().nodeFromJSON(node)
  n.check()
  return n
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

function elementToJSON(el: Y.XmlElement): DocNode {
  const attrs = el.getAttributes() as Record<string, unknown>
  const content: DocNode[] = []
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const d of child.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof d.insert !== 'string' || d.insert.length === 0) continue
        const marks = Object.entries(d.attributes ?? {}).map(([name, value]) => {
          const type = name.split('--')[0]!
          return value && typeof value === 'object' && Object.keys(value).length
            ? { type, attrs: value as Record<string, unknown> }
            : { type }
        })
        content.push(marks.length ? { type: 'text', text: d.insert, marks } : { type: 'text', text: d.insert })
      }
    } else if (child instanceof Y.XmlElement) {
      content.push(elementToJSON(child))
    }
  }
  const node: DocNode = { type: el.nodeName }
  if (Object.keys(attrs).length) node.attrs = attrs
  if (content.length) node.content = content
  return node
}

function yText(el: Y.XmlElement | Y.XmlText): string {
  if (el instanceof Y.XmlText) {
    return (el.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('')
  }
  return el
    .toArray()
    .map((c) => (c instanceof Y.XmlElement || c instanceof Y.XmlText ? yText(c) : ''))
    .join('')
}

function nodeText(node: DocNode): string {
  if (typeof node.text === 'string') return node.text
  return (node.content ?? []).map(nodeText).join('')
}

function yKids(el: Y.XmlElement): Y.XmlElement[] {
  return el.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
}

function yId(el: Y.XmlElement): string | null {
  const id = el.getAttribute('id')
  return typeof id === 'string' && id ? id : null
}

function withNodeId(node: DocNode, id: string | null): DocNode {
  return id ? { ...node, attrs: { ...(node.attrs ?? {}), id } } : node
}

/**
 * 新しい節に、差し替える前の要素の ID を引き継がせる。
 *   - 項目・行・セル（目印つきの入れ物の子）: まず、文字が同じもの同士を結ぶ。残りは並びの順に結ぶ。
 *     相手のいない新しい子は、新しい ID のまま。
 *   - そのほかの子（項目の中の段落など）: 同じ位置で、種類が同じなら引き継ぐ。
 * こうしておくと、差し替えの後も、動いていない項目・セルの ID が変わらない。
 */
function alignIds(old: Y.XmlElement, node: DocNode): DocNode {
  if (old.nodeName !== node.type) return node
  const out = withNodeId(node, yId(old))
  const kids = node.content ?? []
  const oldKids = yKids(old)
  if (kids.length === 0 || oldKids.length === 0 || kids.some((k) => typeof k.text === 'string')) return out
  if (!KEYED.has(old.nodeName)) {
    out.content = kids.map((k, i) => (oldKids[i] ? alignIds(oldKids[i]!, k) : k))
    return out
  }
  const used = new Set<Y.XmlElement>()
  const pair = new Array<Y.XmlElement | null>(kids.length).fill(null)
  const oldTexts = oldKids.map(yText)
  kids.forEach((k, i) => {
    const text = nodeText(k)
    const j = oldKids.findIndex((o, n) => !used.has(o) && o.nodeName === k.type && oldTexts[n] === text)
    if (j >= 0) {
      pair[i] = oldKids[j]!
      used.add(oldKids[j]!)
    }
  })
  // 残った新しい子と古い子を、並びの順に結ぶ（文を書き換えた項目が、元の ID を引き継ぐ）。
  const left = oldKids.filter((o) => !used.has(o))
  kids.forEach((k, i) => {
    if (pair[i]) return
    const j = left.findIndex((o) => o.nodeName === k.type)
    if (j >= 0) pair[i] = left.splice(j, 1)[0]!
  })
  out.content = kids.map((k, i) => (pair[i] ? alignIds(pair[i]!, k) : k))
  return out
}

/** いちばん長い「順番が変わっていない並び」（その場に残す子を決める）。入力は、古い並びでの位置。 */
function longestIncreasing(seq: number[]): Set<number> {
  const n = seq.length
  const len = new Array<number>(n).fill(1)
  const prev = new Array<number>(n).fill(-1)
  let best = -1
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (seq[j]! < seq[i]! && len[j]! + 1 > len[i]!) {
        len[i] = len[j]! + 1
        prev[i] = j
      }
    }
    if (best < 0 || len[i]! > len[best]!) best = i
  }
  const keep = new Set<number>()
  for (let i = best; i >= 0; i = prev[i]!) keep.add(i)
  return keep
}

/** 節1つを、y-tiptap と同じ形の Y.XmlElement にする（別の文書の上に作る。入れるときは clone する）。 */
function buildY(wrapper: DocNode): Y.XmlElement[] {
  const tmp = new Y.Doc()
  const frag = tmp.getXmlFragment('x')
  prosemirrorJSONToYXmlFragment(pmSchema(), { type: 'doc', content: [wrapper] }, frag)
  return frag.toArray() as Y.XmlElement[]
}

function setAttrs(el: Y.XmlElement, node: DocNode): void {
  const want = pm(node).attrs as Record<string, unknown>
  const have = el.getAttributes() as Record<string, unknown>
  for (const [key, value] of Object.entries(want)) {
    if (value === null || value === undefined) {
      if (key in have) el.removeAttribute(key)
    } else if (!same(have[key], value)) {
      el.setAttribute(key, value as never)
    }
  }
  for (const key of Object.keys(have)) if (!(key in want)) el.removeAttribute(key)
}

const yMeta = () => ({ mapping: new Map(), isOMark: new Map() }) as never

/**
 * 要素を node に合わせる。node の ID は alignIds で引き継ぎ済みのこと。mirror は node を Y の形にしたもの（写す元）。
 *   - 目印つきの入れ物（リスト・表・表の行）: 子を ID で合わせる。残る子は、その場で中身だけ直す。無くなった子は
 *     消し、新しい子は足す。**順番が変わった子は、消して同じ ID で入れ直す**（その場で書き換えると、人が打った文字が
 *     別の項目に入ってしまうため）。
 *   - そのほか: y-tiptap の差分の関数（画面の編集を Yjs に直すときと同じもの）に任せる。
 */
function patchTree(doc: Y.Doc, el: Y.XmlElement, node: DocNode, mirror: Y.XmlElement): void {
  if (!KEYED.has(el.nodeName)) {
    updateYFragment(doc, el, pm(node), yMeta())
    return
  }
  setAttrs(el, node)
  const kids = node.content ?? []
  const mirrorKids = yKids(mirror)
  const oldKids = yKids(el)
  const oldIndex = new Map<string, number>()
  oldKids.forEach((k, i) => {
    const id = yId(k)
    if (id && !oldIndex.has(id)) oldIndex.set(id, i)
  })
  const matched: { at: number; old: number }[] = []
  kids.forEach((k, i) => {
    const id = typeof k.attrs?.id === 'string' ? k.attrs.id : null
    const j = id ? oldIndex.get(id) : undefined
    if (j !== undefined && oldKids[j]!.nodeName === k.type) matched.push({ at: i, old: j })
  })
  const lis = longestIncreasing(matched.map((m) => m.old))
  const stay = new Map<number, Y.XmlElement>()
  matched.forEach((m, n) => {
    if (lis.has(n)) stay.set(m.at, oldKids[m.old]!)
  })
  const keep = new Set(stay.values())
  const all = el.toArray()
  for (let i = all.length - 1; i >= 0; i--) if (!keep.has(all[i] as Y.XmlElement)) el.delete(i, 1)
  kids.forEach((k, i) => {
    const kept = stay.get(i)
    if (kept) patchTree(doc, kept, k, mirrorKids[i]!)
    else el.insert(i, [mirrorKids[i]!.clone()])
  })
}

function findUnits(el: Y.XmlElement, out: UnitRef[]): void {
  for (const child of yKids(el)) {
    const kind = unitKind(child.nodeName)
    if (kind) out.push({ id: yId(child), unit: child, kind })
    findUnits(child, out)
  }
}

function collectUrls(node: DocNode, out: string[]): void {
  for (const mark of node.marks ?? []) {
    if (mark.type === 'link') out.push(String(mark.attrs?.href ?? ''))
  }
  for (const child of node.content ?? []) collectUrls(child, out)
}

/**
 * Yjs の上の文書の扱い。部屋のエンジン（T2a-3）は、これだけを通して文書を読み書きする。
 * 試作B の EditorAdapter と同じ操作（Plate の分は除いた）。
 */
export const docModel = {
  /** タブの本文（無ければ作られる）。 */
  root(doc: Y.Doc, tabId: string): Y.XmlFragment {
    return tabBody(doc, tabId)
  },

  /** いちばん上の階のブロックを、並びの順に。 */
  blocks(root: Y.XmlFragment): Y.XmlElement[] {
    return root.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
  },

  blockId(block: Y.XmlElement): string | null {
    return yId(block)
  },

  setBlockId(block: Y.XmlElement, id: string): void {
    block.setAttribute('id', id)
  },

  /** ブロック（か単位）を、保存してあるとおりの素の JSON で。 */
  toNode(block: Y.XmlElement): DocNode {
    return elementToJSON(block)
  },

  nodeId(node: DocNode): string | null {
    const id = node.attrs?.id
    return typeof id === 'string' && id ? id : null
  },

  withId(node: DocNode, id: string): DocNode {
    return { ...node, attrs: { ...(node.attrs ?? {}), id } }
  },

  /** エージェントに見せる種類の名前（heading、paragraph、bullet_list、table など）。 */
  nodeKind(node: DocNode): BlockKind | string {
    return blockKind(node) ?? node.type
  },

  /**
   * Markdown → いちばん上の階の節。ID を持つ種類の節には、新しい ID を付ける（入れ子の中も）。いちばん上の階の ID は
   * エンジンが決め直す（差し替えは元の ID を引き継ぐ）。Markdown の中の印は無視する。
   */
  parseMarkdown(markdown: string): DocNode[] {
    return assignIds(parseMarkdown(markdown))
  },

  serializeMarkdown(nodes: DocNode[]): string {
    return serializeMarkdown(nodes)
  },

  /** index の位置に節（ID つき）を、y-tiptap と同じ形で入れる。 */
  insert(root: Y.XmlFragment, index: number, nodes: DocNode[]): void {
    if (nodes.length === 0) return
    const tmp = new Y.Doc()
    const frag = tmp.getXmlFragment('x')
    prosemirrorJSONToYXmlFragment(pmSchema(), { type: 'doc', content: nodes }, frag)
    const clones = frag.toArray().map((c) => (c as Y.XmlElement).clone())
    root.insert(index, clones)
    tmp.destroy()
  },

  remove(root: Y.XmlFragment, index: number, count: number): void {
    root.delete(index, count)
  },

  /** 文字だけのブロック（段落・見出し・コード）なら、書式ごとの文字の並び。そうでなければ null。 */
  runsOfNode(node: DocNode): Run[] | null {
    if (!TEXT_BLOCKS.has(node.type)) return null
    const n = pm(node)
    const runs: Run[] = []
    let simple = true
    n.forEach((child) => {
      if (!child.isText) {
        simple = false
        return
      }
      const attrs: Record<string, unknown> = {}
      for (const mark of child.marks) attrs[mark.type.name] = mark.attrs
      runs.push({ text: child.text ?? '', attrs })
    })
    return simple ? runs : null
  },

  /** 同じ節で、文字だけを空にしたもの。 */
  emptied(node: DocNode): DocNode {
    const { content: _content, ...rest } = node
    return rest
  },

  /** 文字だけのブロックの、文字を持つ Y.XmlText（create=true なら、空のブロックに作る）。 */
  textOf(block: Y.XmlElement, create: boolean): Y.XmlText | null {
    if (!TEXT_BLOCKS.has(block.nodeName)) return null
    const children = block.toArray()
    if (children.length === 0) {
      if (!create) return null
      const text = new Y.XmlText()
      block.insert(0, [text])
      return text
    }
    if (children.length === 1 && children[0] instanceof Y.XmlText) return children[0]
    return null
  },

  /** ブロックの属性だけを node に合わせる（文字は触らない）。種類が違えば false。 */
  patchShell(block: Y.XmlElement, node: DocNode): boolean {
    if (block.nodeName !== node.type) return false
    setAttrs(block, node)
    return true
  },

  /** 入れ子のあるブロックを、できるだけ小さな差分で node に合わせる。種類が違えば false。 */
  patchDeep(doc: Y.Doc, block: Y.XmlElement, node: DocNode): boolean {
    if (block.nodeName !== node.type) return false
    const aligned = alignIds(block, node)
    pm(aligned)
    patchTree(doc, block, aligned, buildY(aligned)[0]!)
    return true
  },

  /** ブロックの中の Y.XmlText の全部（文書の順）。 */
  texts(block: Y.XmlElement): Y.XmlText[] {
    const out: Y.XmlText[] = []
    const walk = (t: Y.XmlElement | Y.XmlText) => {
      if (t instanceof Y.XmlText) {
        out.push(t)
        return
      }
      for (const c of t.toArray()) if (c instanceof Y.XmlElement || c instanceof Y.XmlText) walk(c)
    }
    walk(block)
    return out
  },

  /** ブロックの中の単位（リストの項目、チェックリストの項目、表のセル）を、文書の順に。 */
  units(block: Y.XmlElement): UnitRef[] {
    const out: UnitRef[] = []
    findUnits(block, out)
    return out
  },

  /**
   * 読んだ節の並びを、その単位と同じ種類の節に直す（単位を差し替える・後ろに足すため）。直せなければ、理由の文字を返す。
   */
  unitNodes(unit: Y.XmlElement, nodes: DocNode[]): DocNode[] | string {
    const name = unit.nodeName
    if (name === 'tableCell' || name === 'tableHeader') {
      if (nodes.some((n) => n.type !== 'paragraph')) return 'A table cell holds paragraphs only'
      const attrs = { ...(unit.getAttributes() as Record<string, unknown>) }
      return [{ type: name, attrs, content: nodes }]
    }
    // リストの項目。Markdown がリストなら、その項目を使う。そうでなければ、全体を1項目の中身にする。
    let items: DocNode[]
    if (nodes.length === 1 && LIST_TYPES.has(nodes[0]!.type)) items = nodes[0]!.content ?? []
    else if (nodes[0]?.type === 'paragraph') items = [{ type: name, content: nodes }]
    else return 'A list item must start with a paragraph'
    return items.map((item) => {
      const { checked: _checked, ...rest } = (item.attrs ?? {}) as Record<string, unknown>
      const attrs = name === 'taskItem' ? { ...rest, checked: item.attrs?.checked === true } : rest
      return { type: name, attrs, content: item.content }
    })
  },

  /** 単位の中身を、小さな差分で node に合わせる（単位の ID はそのまま）。 */
  patchUnit(doc: Y.Doc, unit: Y.XmlElement, node: DocNode): void {
    const aligned = alignIds(unit, { ...node, type: unit.nodeName })
    updateYFragment(doc, unit, pm(aligned), yMeta())
  },

  /** 単位の後ろに、同じ種類の単位を足す。この形で足せない種類（表のセル）は false。 */
  insertUnitsAfter(unit: Y.XmlElement, nodes: DocNode[]): boolean {
    const parent = unit.parent as Y.XmlElement
    if (!LIST_TYPES.has(parent.nodeName)) return false
    const fresh = nodes.map((n) => withNodeId(n, typeof n.attrs?.id === 'string' ? n.attrs.id : newBlockId()))
    const list = buildY({ type: parent.nodeName, content: fresh })[0]!
    const index = parent.toArray().indexOf(unit)
    parent.insert(
      index + 1,
      yKids(list).map((k) => k.clone()),
    )
    return true
  },

  /** 単位を消す。空になったリストも消す。この形で消せない種類（表のセル）は false。 */
  removeUnit(unit: Y.XmlElement): boolean {
    let el = unit
    let parent = el.parent as Y.XmlElement | Y.XmlFragment
    if (!(parent instanceof Y.XmlElement) || !LIST_TYPES.has(parent.nodeName)) return false
    for (;;) {
      parent.delete(parent.toArray().indexOf(el), 1)
      if (parent.length > 0 || !(parent instanceof Y.XmlElement) || !LIST_TYPES.has(parent.nodeName)) break
      el = parent
      parent = el.parent as Y.XmlElement | Y.XmlFragment
    }
    return true
  },

  /** 節の中のリンクの URL の全部。 */
  urls(node: DocNode): string[] {
    const out: string[] = []
    collectUrls(node, out)
    return out
  },

  /** 画面のエディターの awareness の状態の中の、カーソルの位置（Yjs の相対位置の JSON）。 */
  cursorPositions(state: Record<string, unknown>): unknown[] {
    const cursor = (state?.cursor ?? null) as { anchor?: unknown; head?: unknown } | null
    return [cursor?.anchor, cursor?.head].filter((p) => p != null)
  },

  /** 画面のカーソルの拡張が読む awareness の状態（anchor と head は Yjs の相対位置）。 */
  awarenessState(
    user: { id: string; name: string; color: string; kind: 'human' | 'agent' },
    anchor: Y.RelativePosition | null,
    head: Y.RelativePosition | null,
  ): Record<string, unknown> {
    return {
      user: { id: user.id, name: user.name, color: user.color, kind: user.kind },
      cursor:
        anchor && head ? { anchor: Y.relativePositionToJSON(anchor), head: Y.relativePositionToJSON(head) } : null,
    }
  },
}

export type DocModel = typeof docModel

// ---- 文書全体の ID -------------------------------------------------------------------------------------------------

export interface IdEntry {
  id: string | null
  tab: string
  /** 単位なら、入っているブロックの ID。ブロックなら null。 */
  block: string | null
  type: string
  element: Y.XmlElement
}

export interface IdScan {
  /** 全部のタブの、全部のブロックと単位（タブの順、その中は文書の順）。 */
  entries: IdEntry[]
  /** 2回以上使われている ID（全部のタブを通して）。 */
  duplicates: string[]
  /** ID の無いブロックと単位。 */
  missing: IdEntry[]
  /** 決まりでは ID を持つはずなのに持たない節（入れ子の段落など）の数。エージェントが指すものではない。 */
  missingNested: number
}

/**
 * 全部のタブを通して、ブロックと単位の ID を確かめる。ID は文書全体で重ならないこと（SPEC v05 T2a-1）。
 * 読むだけ。直す（どちらが ID を持ち続けるか）のは部屋の仕事（T2a-3）。どちらを先に見たかは部屋しか知らないため。
 *
 * `tabIds` を渡すと、文書のタブの一覧の代わりに、そのタブ（根の断片 `body:<ID>`）を、その順に見る。タブの一覧を持たない
 * 種類（スライド: 欄1つがタブ1つ。SPEC v07 3b 章 V6）が使う。渡さなければ、今までどおり文書のタブの一覧。
 */
export function scanIds(doc: Y.Doc, tabIds?: readonly string[]): IdScan {
  const entries: IdEntry[] = []
  let missingNested = 0
  for (const tabId of tabIds ?? listTabs(doc).map((t) => t.id)) {
    const tab = { id: tabId }
    for (const block of docModel.blocks(tabBody(doc, tab.id))) {
      const blockId = yId(block)
      entries.push({ id: blockId, tab: tab.id, block: null, type: block.nodeName, element: block })
      for (const u of docModel.units(block)) {
        entries.push({ id: u.id, tab: tab.id, block: blockId, type: u.unit.nodeName, element: u.unit })
      }
      const walk = (el: Y.XmlElement, top: boolean) => {
        if (!top && !unitKind(el.nodeName) && carriesId(el.nodeName) && yId(el) === null) missingNested++
        for (const c of yKids(el)) walk(c, false)
      }
      walk(block, true)
    }
  }
  const seen = new Map<string, number>()
  for (const e of entries) if (e.id) seen.set(e.id, (seen.get(e.id) ?? 0) + 1)
  return {
    entries,
    duplicates: [...seen].filter(([, n]) => n > 1).map(([id]) => id),
    missing: entries.filter((e) => e.id === null),
    missingNested,
  }
}

/** タブの本文の中の、許さないリンクの URL の全部（保存してある文書を確かめるため）。 */
export function unsafeUrlsIn(root: Y.XmlFragment): string[] {
  return docModel
    .blocks(root)
    .flatMap((b) => docModel.urls(elementToJSON(b)))
    .filter((u) => !isSafeUrl(u))
}
