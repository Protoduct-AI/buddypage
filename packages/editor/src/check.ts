// 1つの節・1つの属性・1つの書式を、決まりで確かめる小さな口（T2a-2 で足した。部屋の更新の検査が使う）。
//
// 部屋は、Yjs の更新を当てる前に、更新の中の項目（節の要素、文字、書式、属性の値）を1つずつ見る
// （packages/api/src/doc/check/）。そのとき「この親の中に、この種類の節を置けるか」「この属性の名前と値は決まりに
// 合うか」「この書式は決まりにあるか」を、エディターと同じ決まり（ProseMirror のスキーマ）で答えるのが、ここ。
// validateNodes（節の木をまるごと確かめる）も、属性と書式の確かめは、ここの関数を使う（同じ決まりを2つ書かない）。
//
// 並びや数の決まり（「項目の最初は段落」「行にはセルが1つ以上」など）は、ここでは見ない。2人が同時に消す・足すと、
// 正しい人どうしの編集の組み合わせでも崩れうるため（部屋は、それを理由に人の文書を捨てさせない）。
import { isBlockId } from './ids'
import { carriesId, pmSchema } from './model'
import {
  ALIGN,
  isAttachmentId,
  isCalloutKind,
  isCaption,
  isChipDate,
  isFileName,
  isGalleryColumns,
  isPersonId,
  isSafeLanguage,
  LIST_STYLE,
  MAX_ALT,
  MAX_CAPTION,
  MAX_FILE_NAME,
} from './rules'
import { isSafeUrl } from './url'

export type ItemProblemReason = 'unsafe_url' | 'bad_attribute' | 'bad_id'

export interface ItemProblem {
  reason: ItemProblemReason
  /** 記録用の短い説明。中身の全文は入れない。 */
  detail: string
}

/** 決まりにある節の種類か（文書の根 `doc` は入れない）。 */
export function isNodeType(name: unknown): name is string {
  return typeof name === 'string' && name !== 'doc' && name in pmSchema().nodes
}

/** 決まりにある書式の種類か。y-tiptap は同じ種類の2つめを「名前--ハッシュ」にするので、`--` より前で見る。 */
export function markBase(key: string): string {
  return key.split('--')[0] ?? key
}

export function isMarkType(key: unknown): key is string {
  return typeof key === 'string' && markBase(key) in pmSchema().marks
}

const childCache = new Map<string, ReadonlySet<string> | null>()

/**
 * 親（null は文書の根）の中に置ける節の種類の全部（`text` を含むことがある）。並びと数は見ない。
 * 知らない親は null。
 */
export function allowedChildren(parent: string | null): ReadonlySet<string> | null {
  const key = parent ?? 'doc'
  if (childCache.has(key)) return childCache.get(key) ?? null
  const type = pmSchema().nodes[key]
  let out: Set<string> | null = null
  if (type) {
    out = new Set<string>()
    const seen = new Set<unknown>()
    const stack = [type.contentMatch]
    while (stack.length > 0) {
      const m = stack.pop()!
      if (seen.has(m)) continue
      seen.add(m)
      for (let i = 0; i < m.edgeCount; i++) {
        const edge = m.edge(i)
        out.add(edge.type.name)
        stack.push(edge.next)
      }
    }
  }
  childCache.set(key, out)
  return out
}

/** 親の中に、文字（Yjs の XmlText）を置けるか。 */
export function allowsText(parent: string | null): boolean {
  return allowedChildren(parent)?.has('text') ?? false
}

/**
 * 節の属性1つを確かめる。問題が無ければ null。値が null・undefined（属性を消す）は、知っている名前なら通す。
 * 見出しの段が「無い」ことは、ここでは見ない（属性1つずつの確かめのため。validateNodes が見る）。
 */
export function checkAttribute(nodeType: string, key: string, value: unknown): ItemProblem | null {
  const nodeSpec = pmSchema().nodes[nodeType]
  const known = nodeSpec ? Object.keys(nodeSpec.spec.attrs ?? {}) : []
  if (!known.includes(key))
    return { reason: 'bad_attribute', detail: `${nodeType}: unknown attribute ${key.slice(0, 40)}` }
  if (key === 'id') {
    if (value === null || value === undefined) return null
    if (!carriesId(nodeType)) return { reason: 'bad_attribute', detail: `${nodeType}: no id allowed` }
    return isBlockId(value) ? null : { reason: 'bad_id', detail: `${nodeType}: id has a bad shape` }
  }
  const bad = (detail: string): ItemProblem => ({ reason: 'bad_attribute', detail })
  switch (`${nodeType}.${key}`) {
    case 'heading.level':
      return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 6
        ? null
        : bad('heading level must be 1 to 6')
    case 'orderedList.start':
      return value === undefined || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1e9)
        ? null
        : bad('list start must be an integer from 0')
    case 'orderedList.type':
      return value === undefined || LIST_STYLE.has(value as never) ? null : bad('list style not allowed')
    case 'taskItem.checked':
      return value === undefined || typeof value === 'boolean' ? null : bad('checked must be true or false')
    case 'codeBlock.language':
      return value === undefined || isSafeLanguage(value) ? null : bad('code language not allowed')
    case 'image.attachment':
      return isAttachmentId(value) ? null : bad('image must point at an attachment of the document')
    case 'file.attachment':
      return isAttachmentId(value) ? null : bad('file must point at an attachment of the document')
    case 'file.name':
      return value === undefined || isFileName(value)
        ? null
        : bad(`file name must be one line of text up to ${MAX_FILE_NAME} characters`)
    case 'mention.person':
      return isPersonId(value) ? null : bad('mention must point at a person id')
    case 'date.date':
      return isChipDate(value) ? null : bad('date must be a calendar day YYYY-MM-DD')
    case 'image.alt':
      return value === undefined || value === null || (typeof value === 'string' && value.length <= MAX_ALT)
        ? null
        : bad(`image alt must be text up to ${MAX_ALT} characters`)
    case 'image.caption':
      return value === undefined || isCaption(value)
        ? null
        : bad(`image caption must be one line of text up to ${MAX_CAPTION} characters`)
    case 'callout.kind':
      return isCalloutKind(value) ? null : bad('callout kind must be note, tip, important, warning or caution')
    case 'gallery.columns':
      return value === undefined || isGalleryColumns(value) ? null : bad('gallery columns must be 2 to 6, or null')
    case 'tableCell.colspan':
    case 'tableCell.rowspan':
    case 'tableHeader.colspan':
    case 'tableHeader.rowspan':
      return value === undefined || (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 100)
        ? null
        : bad(`${key} must be 1 to 100`)
    case 'tableCell.colwidth':
    case 'tableHeader.colwidth':
      return value === undefined ||
        value === null ||
        (Array.isArray(value) &&
          value.length <= 100 &&
          value.every((x) => x === null || (Number.isInteger(x) && x > 0 && x < 10_000)))
        ? null
        : bad('colwidth must be a list of widths')
    case 'tableCell.align':
    case 'tableHeader.align':
      return value === undefined || ALIGN.has(value as never) ? null : bad('align not allowed')
  }
  // 決まりにある、ほかの属性（値の形を決めていないもの）は、ふつうの値（文字・数・真偽・null）だけ。
  if (value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value)) {
    return typeof value === 'string' && value.length > 1000 ? bad(`${nodeType}: ${key} too long`) : null
  }
  return bad(`${nodeType}: ${key} must be a plain value`)
}

/**
 * 書式1つ（種類と属性）を確かめる。問題が無ければ null。知らない種類は bad_attribute。
 * リンクは、安全な URL だけ。class は付けさせない（アプリ自身のクラスで見た目を変えられるため）。
 */
export function checkMark(type: string, attrs: Record<string, unknown> | null | undefined): ItemProblem | null {
  const markType = pmSchema().marks[type]
  if (!markType) return { reason: 'bad_attribute', detail: `unknown mark ${type.slice(0, 40)}` }
  const a = attrs ?? {}
  for (const k of Object.keys(a)) {
    if (!(k in (markType.spec.attrs ?? {})))
      return { reason: 'bad_attribute', detail: `${type}: unknown attribute ${k.slice(0, 40)}` }
  }
  if (type !== 'link') return null
  if (!isSafeUrl(a.href)) return { reason: 'unsafe_url', detail: `link: ${String(a.href).slice(0, 120)}` }
  if (a.class !== undefined && a.class !== null) return { reason: 'bad_attribute', detail: 'link: class not allowed' }
  if (a.target !== undefined && a.target !== null && a.target !== '_blank')
    return { reason: 'bad_attribute', detail: 'link: target not allowed' }
  if (a.rel !== undefined && a.rel !== null && (typeof a.rel !== 'string' || !/^[a-z ]{0,60}$/.test(a.rel)))
    return { reason: 'bad_attribute', detail: 'link: rel not allowed' }
  if (a.title !== undefined && a.title !== null && (typeof a.title !== 'string' || a.title.length > 500))
    return { reason: 'bad_attribute', detail: 'link: title must be text up to 500 characters' }
  return null
}
