// 文書の決まりを素のデータで持つ所と、属性の値をきれいにする所。エディターの部品を読み込まないので、
// ほかのどのファイルからも、読み込みの輪を作らずに使える。
import { isBlockId } from './ids'
import { isSafeUrl, trimUrl } from './url'

/**
 * 文書の決まりの版。許す中身を変えたら上げる（保存してある文書を移せるように。部屋は、最後に確かめた版を持つ）。
 */
export const SCHEMA_VERSION = 2
// 版の記録: 1 = 段2a（T2a-1）。2 = チップ（T2b-7。行の中の `mention`・`date` を足した。足しただけなので、版1の文書は
// そのまま版2の決まりに合う。移し替えは要らない）。

/** いちばん上の階のブロックの種類（文書の中と Yjs の中の名前）。 */
export const BLOCK_TYPES = [
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'codeBlock',
  'table',
  'horizontalRule',
  'image',
] as const

/** ブロックの中で、ID を持つ単位: リストの項目、チェックリストの項目、表のセル。 */
export const UNIT_TYPES = ['listItem', 'taskItem', 'tableCell', 'tableHeader'] as const

/**
 * ID を付ける種類。段落や引用などは、入れ子の中（項目・セル・引用の中）でも付く。表の行にも付く
 * （行の ID は表の差分を取るときの目印で、エージェントが指すものではない）。
 */
export const ID_TYPES: string[] = [...BLOCK_TYPES, ...UNIT_TYPES, 'tableRow']

/** 決まりが許す、節の種類の全部。 */
export const NODE_TYPES = [
  'doc',
  'text',
  'hardBreak',
  'tableRow',
  ...BLOCK_TYPES,
  ...UNIT_TYPES,
  'mention',
  'date',
] as const

/** 行の中のチップ（T2b-7）。文字と同じ所に置ける、中身の無い部品。Markdown から読むときは書式を付けない（Yjs も部品の書式を持たない）。 */
export const CHIP_TYPES = ['mention', 'date'] as const

/**
 * メンションのチップが指す人の ID の形（利用者の表の id。UUID や、開発用の短い ID）。**文書には ID だけを持つ**
 * （名前を写さない。共有を外された人の名前が文書に残らないように）。名前は読むときに、その文書を今見られる人の分だけ
 * 引く（SPEC v08 の T2b-7）。その人が本当に見られるかは、部屋ではなく経路と道具が確かめる（部屋は形だけ）。
 */
export const PERSON_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function isPersonId(v: unknown): v is string {
  return typeof v === 'string' && PERSON_ID_RE.test(v)
}

/** Markdown の中でチップを書く形: `@[名前](person:ID)`、`@[2026-11-27](date:2026-11-27)`。 */
export const PERSON_SCHEME = 'person:'
export const DATE_SCHEME = 'date:'

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** 日付のチップの値: 暦にある日（`YYYY-MM-DD`。0001〜9999 年。時刻と時差は持たない）。 */
export function isChipDate(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const m = DATE_RE.exec(v)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false
  const days = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return d <= days[mo - 1]!
}

/** 決まりが許す、書式の種類の全部。 */
export const MARK_TYPES = ['bold', 'italic', 'strike', 'code', 'link'] as const

export const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const

const LANGUAGE_RE_SOURCE = /^[A-Za-z0-9_+#.-]{1,40}$/
export const LANGUAGE_RE = LANGUAGE_RE_SOURCE

/** 残すコードの言語の名前: 英字・数字と _ + # . - だけ（画面ではクラスの名前になる）。 */
export function isSafeLanguage(lang: unknown): boolean {
  return lang === null || (typeof lang === 'string' && LANGUAGE_RE.test(lang))
}

/**
 * 画像が指せるのは、その文書の添付の ID だけ（SPEC v05 T2a-1・6章）。外の URL の画像は決まりに入れない
 * （開いた人を外から追跡させない。画像の読み込み先を広げない）。添付の ID は本体の表の id（UUID）か、
 * 写しで作る 32桁の16進。添付が本当にその文書のものかは、部屋と経路が確かめる（T2a-7）。
 */
export const ATTACHMENT_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/

export function isAttachmentId(v: unknown): v is string {
  return typeof v === 'string' && ATTACHMENT_ID_RE.test(v)
}

/** Markdown の中で添付を指す書き方: `![代替の文字](attachment:ID)`。 */
export const ATTACHMENT_SCHEME = 'attachment:'

/** 画像の代替の文字の長さの上限。 */
export const MAX_ALT = 1000

export const ALIGN = new Set([null, 'left', 'right', 'center'])
export const LIST_STYLE = new Set([null, '1', 'a', 'A', 'i', 'I'])

// ---- 属性の値をきれいにする -------------------------------------------------------------------------------------

/** 外へのリンクに付ける rel（SPEC v05 6章: 開いた先に元のページの情報を渡さない）。 */
export const LINK_REL = 'noopener noreferrer nofollow ugc'

/**
 * リンクを描くときの属性。部屋・公開リンク・画面のどこで描いても、これを使う（文書に入っている rel や target の値は
 * 使わない）。外へのリンク（http・https・mailto）は新しいタブで開き、rel="noopener noreferrer …" を必ず付ける。
 * 文書の中へのリンク（#…）は同じタブ。許さない URL は href を付けない。
 */
export function linkRenderAttrs(href: unknown, title?: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof title === 'string' && title !== '') out.title = title.slice(0, 500)
  if (!isSafeUrl(href)) return out
  // 描く値は、確かめた値（前後の空白を除いたもの）にそろえる。
  out.href = trimUrl(href)
  if (!out.href.startsWith('#')) {
    out.target = '_blank'
    out.rel = LINK_REL
  }
  return out
}

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'string' ? Number(v) : v
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n as number)) : fallback
}

/**
 * 節1つの属性の値を、決まりが許す値にそろえる。エディターの操作の外から入る中身（貼り付けた・落とした HTML）に使う。
 * 人が、部屋に断られる中身を作ってしまわないように。
 */
export function cleanNodeAttrs(type: string, attrs: Record<string, unknown>): Record<string, unknown> {
  const out = { ...attrs }
  if ('id' in out && out.id !== null && !isBlockId(out.id)) out.id = null
  switch (type) {
    case 'heading':
      out.level = clampInt(out.level, 1, 6, 1)
      break
    case 'orderedList':
      if ('start' in out) out.start = clampInt(out.start, 0, 1e9, 1)
      if ('type' in out && !LIST_STYLE.has(out.type as never)) out.type = null
      break
    case 'taskItem':
      if ('checked' in out) out.checked = out.checked === true
      break
    case 'codeBlock':
      if ('language' in out && !isSafeLanguage(out.language)) out.language = null
      break
    case 'image':
      if (typeof out.attachment === 'string') out.attachment = out.attachment.toLowerCase()
      if ('attachment' in out && !isAttachmentId(out.attachment)) out.attachment = null
      if ('alt' in out) {
        const one = typeof out.alt === 'string' ? out.alt.replace(/\s+/g, ' ').trim().slice(0, MAX_ALT) : ''
        out.alt = one === '' ? null : one
      }
      break
    case 'tableCell':
    case 'tableHeader': {
      if ('colspan' in out) out.colspan = clampInt(out.colspan, 1, 100, 1)
      if ('rowspan' in out) out.rowspan = clampInt(out.rowspan, 1, 100, 1)
      const w = out.colwidth
      if (
        'colwidth' in out &&
        w !== null &&
        !(Array.isArray(w) && w.every((x) => x === null || (Number.isInteger(x) && x > 0 && x < 10_000)))
      )
        out.colwidth = null
      if ('align' in out && !ALIGN.has(out.align as never)) out.align = null
      break
    }
  }
  return out
}

/** 書式1つの属性の値を、決まりが許す値にそろえる。許さない URL のリンクは null（書式ごと落とす）。 */
export function cleanMarkAttrs(type: string, attrs: Record<string, unknown>): Record<string, unknown> | null {
  if (type !== 'link') return attrs
  if (!isSafeUrl(attrs.href)) return null
  return {
    ...attrs,
    target: '_blank',
    rel: LINK_REL,
    class: null,
    title: typeof attrs.title === 'string' && attrs.title !== '' ? attrs.title.slice(0, 500) : null,
  }
}
