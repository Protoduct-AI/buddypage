// 文書の決まりを素のデータで持つ所と、属性の値をきれいにする所。エディターの部品を読み込まないので、
// ほかのどのファイルからも、読み込みの輪を作らずに使える。
import { isBlockId } from './ids'
import { isSafeUrl, trimUrl } from './url'

/**
 * 文書の決まりの版。許す中身を変えたら上げる（保存してある文書を移せるように。部屋は、最後に確かめた版を持つ）。
 */
export const SCHEMA_VERSION = 4
// 版の記録: 1 = 段2a（T2a-1）。2 = チップ（T2b-7。行の中の `mention`・`date` を足した。足しただけなので、版1の文書は
// そのまま版2の決まりに合う。移し替えは要らない）。3 = 文書の表現（TE-1。SPEC_doc_rich_v01 5.1: 囲み `callout`、画像の
// 横並び `gallery`、画像のキャプション `image.caption`、表のセルの中の画像。足しただけなので、版1・2の文書はそのまま
// 版3の決まりに合う）。4 = ファイル（TD-2。ブロックの `file`。足しただけなので、版3の文書はそのまま版4の決まりに合う）。
// 版3 が TE-1 だけで先に本番に出たので、ファイルは版4 に分けた（SPEC_doc_rich_v01 10.1 の「分けてよい」）。開いたままの
// 版3 の画面は、決まりの版の門（TE-0）でつながせない（つながせると、知らない `file` を Yjs から消す。test/files.test.ts）。
// **版を上げたら、`@app/shared` の `DOC_EDITOR_RULES` も同じ数にする**（決まりの版の門。TE-0）。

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
  'file',
  'callout',
  'gallery',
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

/** Markdown の中で添付を指す書き方: 画像は `![代替の文字](attachment:ID)`、ファイルは `[名前](attachment:ID)`。 */
export const ATTACHMENT_SCHEME = 'attachment:'

/** 画像の代替の文字の長さの上限。 */
export const MAX_ALT = 1000

/**
 * 添付を指す節の種類（TD-2）。版の添付の行・部屋の `images`・公開リンクの署名の道は、この全部の参照を拾う
 * （packages/api/src/lib/attachments.ts の `attachmentRefsIn`）。
 */
export const ATTACHMENT_NODE_TYPES = ['image', 'file'] as const

/**
 * ファイルのブロックの表示名の長さの上限（字。コードポイントで数える）。種類と大きさは節に持たない（サーバーの答えから
 * 出す。偽の種類を節に書いて、見え方を変えさせないため。SPEC_files 5.4）。
 */
export const MAX_FILE_NAME = 200

/** 表示名に置かない字: 制御文字と、向きを変える字（U+202A〜202E、U+2066〜2069。名前で拡張子を偽らせない）。 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を見るのが目的
const FILE_NAME_BAD = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/

/**
 * ファイルの表示名として置ける値か（null は名前なし。画面はサーバーの答えの名前を出す）。文字列は決まりの形
 * （`normalizeFileName` を通しても変わらないもの）だけ。空・空白だけ・前後の空白・改行の類は、Markdown の
 * 行き帰りで形が変わるので受けない。
 */
export function isFileName(v: unknown): v is string | null {
  if (v === null) return true
  return typeof v === 'string' && normalizeFileName(v) === v
}

/**
 * 表示名の決まりの形: 1行の素の文字。制御文字と向きを変える字は除き、空白は1つにまとめ、前後は削る。200 字まで。
 * 空なら null。
 */
export function normalizeFileName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const one = v.replace(new RegExp(FILE_NAME_BAD.source, 'g'), ' ').replace(/\s+/g, ' ').trim()
  const cut = [...one].slice(0, MAX_FILE_NAME).join('').trim()
  return cut === '' ? null : cut
}

/** 画像のキャプションの長さの上限（TE-1。1行の素の文字）。 */
export const MAX_CAPTION = 500

/** 囲みの種類（TE-1。GitHub の5種と同じ。Markdown は `> [!NOTE]`）。 */
export const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type CalloutKind = (typeof CALLOUT_KINDS)[number]

export function isCalloutKind(v: unknown): v is CalloutKind {
  return typeof v === 'string' && (CALLOUT_KINDS as readonly string[]).includes(v)
}

/** 画像の横並びの列の数（2〜6。null は自動）と、1つの並びの画像の数の上限（TE-1）。 */
export const GALLERY_MIN_COLUMNS = 2
export const GALLERY_MAX_COLUMNS = 6
export const MAX_GALLERY_IMAGES = 24

export function isGalleryColumns(v: unknown): v is number | null {
  return (
    v === null || (Number.isInteger(v) && (v as number) >= GALLERY_MIN_COLUMNS && (v as number) <= GALLERY_MAX_COLUMNS)
  )
}

/** 列の数が自動（null）のときの列の数: 画像が 2〜6 枚ならその数、7 枚以上は 4（1枚以下は 1）。 */
export function galleryColumns(columns: unknown, images: number): number {
  if (isGalleryColumns(columns) && columns !== null) return columns
  if (images <= 1) return 1
  return images <= GALLERY_MAX_COLUMNS ? images : 4
}

/** キャプションの決まり: 1行の素の文字。空白は1つにまとめ、前後を削り、上限で切る。空なら null。 */
export function normalizeCaption(caption: unknown): string | null {
  if (typeof caption !== 'string') return null
  const one = [...caption.replace(/\s+/g, ' ').trim()].slice(0, MAX_CAPTION).join('').trim()
  return one === '' ? null : one
}

/** キャプションとして部屋が受ける値か（null、または 1〜500 字の、改行と前後の空白の無い文字）。 */
export function isCaption(v: unknown): v is string | null {
  return (
    v === null ||
    (typeof v === 'string' && v !== '' && [...v].length <= MAX_CAPTION && !/[\r\n]/.test(v) && v.trim() === v)
  )
}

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
      if ('caption' in out) out.caption = normalizeCaption(out.caption)
      break
    case 'callout':
      if (!isCalloutKind(out.kind)) out.kind = 'note'
      break
    case 'gallery':
      if ('columns' in out) {
        const n = typeof out.columns === 'string' ? Number(out.columns) : out.columns
        out.columns = isGalleryColumns(n) ? n : null
      }
      break
    case 'file':
      if (typeof out.attachment === 'string') out.attachment = out.attachment.toLowerCase()
      if ('attachment' in out && !isAttachmentId(out.attachment)) out.attachment = null
      if ('name' in out) out.name = normalizeFileName(out.name)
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
