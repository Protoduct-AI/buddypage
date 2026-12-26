// 組み立てた文書の決まりと、素の JSON の節を扱う小さな道具。サーバーでも動く（DOM を使わない）。
import { getSchema } from '@tiptap/core'
import type { Schema } from '@tiptap/pm/model'
import { ATTACHMENT_NODE_TYPES, ID_TYPES, isAttachmentId, normalizeFileName } from './rules'
import { extensions } from './schema'
import type { BlockKind, DocMark, DocNode, UnitKind } from './types'
import { newBlockId } from './ids'

let cached: Schema | null = null

/** 共有の拡張から組み立てた ProseMirror のスキーマ。このパッケージの中だけで使う。 */
export function pmSchema(): Schema {
  if (!cached) cached = getSchema(extensions({ assignIds: false }))
  return cached
}

const KIND: Record<string, BlockKind> = {
  paragraph: 'paragraph',
  heading: 'heading',
  bulletList: 'bullet_list',
  orderedList: 'ordered_list',
  taskList: 'checklist',
  blockquote: 'quote',
  codeBlock: 'code',
  table: 'table',
  horizontalRule: 'divider',
  image: 'image',
  callout: 'callout',
  gallery: 'gallery',
  file: 'file',
}

const UNIT_KIND: Record<string, UnitKind> = {
  listItem: 'list_item',
  taskItem: 'check_item',
  tableCell: 'table_cell',
  tableHeader: 'table_header',
}

export function blockKind(node: DocNode): BlockKind | null {
  return KIND[node.type] ?? null
}

export function unitKind(type: string): UnitKind | null {
  return UNIT_KIND[type] ?? null
}

const ID_SET = new Set(ID_TYPES)

export function carriesId(type: string): boolean {
  return ID_SET.has(type)
}

export function nodeId(node: DocNode): string | null {
  const id = node.attrs?.id
  return typeof id === 'string' && id ? id : null
}

export function withId(node: DocNode, id: string | null): DocNode {
  return { ...node, attrs: { ...(node.attrs ?? {}), id } }
}

/** ID を持つ種類で ID が無い節に、新しい ID を付ける。ある ID はそのまま。新しいオブジェクトを返す。 */
export function assignIds(nodes: DocNode[]): DocNode[] {
  const walk = (n: DocNode): DocNode => {
    let out: DocNode = n
    if (carriesId(n.type) && nodeId(n) === null) out = withId(n, newBlockId())
    if (n.content) out = { ...out, content: n.content.map(walk) }
    return out
  }
  return nodes.map(walk)
}

/** 全部の節から ID を外す（中身を比べるため）。新しいオブジェクトを返す。 */
export function stripIds(nodes: DocNode[]): DocNode[] {
  const walk = (n: DocNode): DocNode => {
    const out: DocNode = { ...n }
    if (n.attrs && 'id' in n.attrs) {
      const { id: _id, ...rest } = n.attrs
      if (Object.keys(rest).length) out.attrs = rest
      else delete out.attrs
    }
    if (n.content) out.content = n.content.map(walk)
    return out
  }
  return nodes.map(walk)
}

/**
 * 節を、ただ1つの正しい JSON の形にする: 既定の属性を埋め、同じ書式の隣り合う文字をつなぎ、書式をスキーマの順に
 * 並べる。決まりに合わない（知らない種類、入れ子の誤り、合わない書式）ときは例外を投げる。
 */
export function canonical(nodes: DocNode[]): DocNode[] {
  if (nodes.length === 0) return []
  const doc = pmSchema().nodeFromJSON({ type: 'doc', content: nodes })
  doc.check()
  return ((doc.toJSON() as DocNode).content ?? []) as DocNode[]
}

/** 節の見える文字（改行は "\n" と数える）。 */
export function textOf(node: DocNode): string {
  if (typeof node.text === 'string') return node.text
  if (node.type === 'hardBreak') return '\n'
  // チップ（T2b-7）: メンションは名前を持たないので `@` だけ。日付は日付の文字。
  if (node.type === 'mention') return '@'
  if (node.type === 'date') return typeof node.attrs?.date === 'string' ? node.attrs.date : ''
  return (node.content ?? []).map(textOf).join('')
}

export function sameMarks(a: DocMark[] | undefined, b: DocMark[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
}

/** 節の中のリンクの URL の全部（文書の順）。 */
export function linkUrls(nodes: DocNode[]): string[] {
  const out: string[] = []
  const walk = (n: DocNode) => {
    for (const m of n.marks ?? []) if (m.type === 'link') out.push(String(m.attrs?.href ?? ''))
    for (const c of n.content ?? []) walk(c)
  }
  for (const n of nodes) walk(n)
  return out
}

/** 節の中のメンションの人の ID の全部（重なりなし。文書の順）。 */
export function mentionedPeople(nodes: DocNode[]): string[] {
  const out = new Set<string>()
  const walk = (n: DocNode) => {
    if (n.type === 'mention' && typeof n.attrs?.person === 'string') out.add(n.attrs.person)
    for (const c of n.content ?? []) walk(c)
  }
  for (const n of nodes) walk(n)
  return [...out]
}

/** 節の木（素の JSON か、公開リンクの無害な木のような同じ形）。 */
interface NodeLike {
  type: string
  attrs?: Record<string, unknown>
  content?: readonly NodeLike[]
}

const ATTACHMENT_NODES = new Set<string>(ATTACHMENT_NODE_TYPES)

/**
 * 節の中で、添付を指す節（画像とファイル。TD-2）が指している添付の ID の全部（小文字、重なりなし、文書の順）。
 * 形の合う ID だけ（その文書の添付かは、呼ぶ側が行で確かめる）。
 */
export function attachmentRefsOf(nodes: readonly NodeLike[]): string[] {
  const out = new Set<string>()
  const walk = (n: NodeLike) => {
    if (ATTACHMENT_NODES.has(n.type)) {
      const ref = n.attrs?.attachment
      if (typeof ref === 'string' && isAttachmentId(ref.toLowerCase())) out.add(ref.toLowerCase())
    }
    for (const c of n.content ?? []) walk(c)
  }
  for (const n of nodes) walk(n)
  return [...out]
}

/** ファイルのブロック1つ（TD-2）。名前は表示名（無ければ null。画面はサーバーの答えの名前を出す）。 */
export interface FileBlockRef {
  attachment: string
  name: string | null
}

/**
 * 節の中のファイルのブロックの全部（文書の順。同じ添付は最初の1つだけ）。エージェントの `doc_read` の `files`
 * （TD-6）と、画面（TD-4）が、ここで拾って、種類と大きさをサーバーの答え（`info`）から足す。
 */
export function fileBlocksOf(nodes: readonly NodeLike[]): FileBlockRef[] {
  const out = new Map<string, FileBlockRef>()
  const walk = (n: NodeLike) => {
    if (n.type === 'file') {
      const ref = n.attrs?.attachment
      const attachment = typeof ref === 'string' ? ref.toLowerCase() : ''
      if (isAttachmentId(attachment) && !out.has(attachment)) {
        out.set(attachment, { attachment, name: normalizeFileName(n.attrs?.name) })
      }
    }
    for (const c of n.content ?? []) walk(c)
  }
  for (const n of nodes) walk(n)
  return [...out.values()]
}
