// ボードの要素の決まり（1つだけ）。部屋（サーバー）と画面のつなぎが、同じこの決まりを使う（SPEC v06 2.2、6章）。
//   - 要素の ID: 英数字と `_` `-` の 1〜64字（読み取りの文章に、他人の指示を紛れ込ませない）。
//   - 許す種類と、禁じた種類（外のページを枠で出す embeddable・iframe）。
//   - リンク: http・https・mailto だけ。
//   - 上限の定数（仮の値。T3a-2 が部屋で測って案を置く）。
// 部屋は `checkElement` を、Yjs の値の種類（ContentAny だけ）・キーと ID の一致・クライアント番号の検査と合わせて呼ぶ
// （T3a-2）。値の種類の検査は Yjs の構造を見るので、このパッケージには無い。
import { isIconName } from './icon-names'
import type { BoardElement, NoteColor, Sem, SemKind } from './types'

/**
 * ボードの決まりの版は `@app/shared` の `BOARD_RULES_TARGET` だけ（部屋と画面が名乗る。文書の版とは別）。ここでは別の数を
 * 持たず、出し直す（T3a-2 の申し送り。T3a-2b で二重を解いた）。決まりを変えたら、shared の版を上げる。
 */
export { BOARD_RULES, BOARD_RULES_TARGET } from '@app/shared/close-codes'

// ---- ID ----

/** 要素・グループ・単位の ID の形。 */
export const ELEMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function isElementId(v: unknown): v is string {
  return typeof v === 'string' && ELEMENT_ID_RE.test(v)
}

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** サーバーが振る要素の ID（20字。約119ビット）。Excalidraw の ID と同じ字の種類と長さ。 */
export function newElementId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let s = ''
  // 62 で割った余りの偏りは小さい（256 = 4×62+8）。ID が重ならないことだけが要る
  for (const b of bytes) s += ID_CHARS[b % ID_CHARS.length]
  return s
}

// ---- 種類 ----

/** 部屋に入れてよい種類（段3a）。画像（image）は段3b。 */
export const ELEMENT_TYPES = ['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'frame'] as const
export type ElementType = (typeof ELEMENT_TYPES)[number]
const TYPE_SET = new Set<string>(ELEMENT_TYPES)

/** 名指しで禁じた種類（外のページを枠で出す）。設定・つなぎ・部屋の3か所で切る（SPEC v06 2.4）。 */
export const FORBIDDEN_TYPES = ['embeddable', 'iframe'] as const
const FORBIDDEN_SET = new Set<string>(FORBIDDEN_TYPES)

export function isElementType(v: unknown): v is ElementType {
  return typeof v === 'string' && TYPE_SET.has(v)
}

// ---- リンク ----

export const LINK_SCHEMES = ['http', 'https', 'mailto'] as const

/**
 * 要素のリンクとして受け付ける URL か。http(s)://ホスト… と mailto:… だけ。
 * 文書の `isSafeUrl`（@app/editor）と同じ決まりから、文書の中へのリンク（#…）を除いたもの
 * （test/rules.test.ts が、同じ入力で2つの答えを比べる）。
 */
export function isSafeLink(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > BOARD_LIMITS.linkChars) return false
  // 制御文字は、場所によらず断る（"java\tscript:" をすり抜けさせない）
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を見るのが目的
  if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return false
  // 前後の ASCII の空白だけは、ブラウザーと同じく無視する。全角の空白や NBSP は取らない
  const cleaned = url.replace(/^ +| +$/g, '')
  if (cleaned === '' || /^\s|\s$/.test(cleaned)) return false
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(cleaned)
  if (!m) return false
  const scheme = m[1]!.toLowerCase()
  if (scheme === 'mailto') return cleaned.length > 'mailto:'.length
  if (scheme !== 'http' && scheme !== 'https') return false
  return /^https?:\/\/[^/\\]/i.test(cleaned)
}

// ---- 上限 ----

const KIB = 1024

/**
 * 上限（仮の値。T3a-2 が `bench-room.ts` で要素の数ごとの部屋のメモリーと時間を測って、案を置く）。
 * 文書と同じく、構造の数 15万・5 MiB・1通 1 MiB（@app/shared の LIMITS）は、ボードにも掛かる。
 */
export const BOARD_LIMITS = {
  /** 消していない要素の数。エージェントの書き込みは、配置の前にこれを越えないことを確かめる */
  elements: 5000,
  /** 要素1つの JSON の大きさ（UTF-8 のバイト） */
  elementBytes: 64 * KIB,
  /** 線・矢印・手書きの点の数 */
  points: 5000,
  /** 文字の要素の text・originalText の字数（コードポイント） */
  textChars: 10_000,
  /** フレームの名前の字数 */
  nameChars: 500,
  /** リンクの長さ（文書の MAX_URL_LENGTH と同じ） */
  linkChars: 2048,
  /** 座標・大きさの絶対値（はるか遠くの要素で、外枠の計算や画面をこわさない） */
  coordinate: 10_000_000,
  /** 要素1つの groupIds・boundElements の数 */
  refs: 100,
  // エージェントの頼み方（board_create、board_edit）
  /** 1依頼の単位の数 */
  unitsPerRequest: 200,
  /** 1つの単位の中身（付箋・箱・項目）の数 */
  itemsPerUnit: 300,
  /** 1依頼の中身（付箋・箱・項目・文字）の合計 */
  itemsPerRequest: 1000,
  /** 1つの文（付箋、箱、題、年表の項目、矢印の言葉、文字）の字数（コードポイント） */
  fieldChars: 2000,
  /** 1依頼の字数の合計 */
  charsPerRequest: 100_000,
  /** 1依頼の体の大きさ（JSON の UTF-8 のバイト） */
  requestBytes: 512 * KIB,
  /** board_edit の1依頼の操作の数 */
  opsPerRequest: 100,
} as const

// ---- 色 ----

/** 付箋の色の名前。値は見た目 C（packages/web/src/tokens/tokens.json の `[data-theme^="u-"]` の sticky-*） */
export const NOTE_COLOR_NAMES: readonly NoteColor[] = ['yellow', 'green', 'blue', 'pink', 'purple']

export function isNoteColor(v: unknown): v is NoteColor {
  return typeof v === 'string' && (NOTE_COLOR_NAMES as readonly string[]).includes(v)
}

// ---- 意味の単位の印 ----

export const SEM_KINDS: readonly SemKind[] = [
  'title',
  'section',
  'note',
  'note-text',
  'flow-step',
  'flow-step-text',
  'flow-arrow',
  'flow-label',
  'tl-card',
  'tl-date',
  'tl-title',
  'tl-owner',
  'tl-arrow',
  'unit-title',
  'text',
  'icon',
]

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 印として正しい形か。 */
export function isSem(v: unknown): v is Sem {
  if (!isObj(v)) return false
  if (typeof v.kind !== 'string' || !(SEM_KINDS as readonly string[]).includes(v.kind)) return false
  if (!isElementId(v.unit)) return false
  if (v.box !== undefined && !isElementId(v.box)) return false
  if (v.color !== undefined && !isNoteColor(v.color)) return false
  if (!Array.isArray(v.placed) || v.placed.length !== 4 || !v.placed.every((n) => Number.isFinite(n))) return false
  if (v.grid !== undefined) {
    if (!isObj(v.grid)) return false
    const { cols, noteW } = v.grid
    if (!Number.isInteger(cols) || (cols as number) < 1 || (cols as number) > 64) return false
    if (!Number.isFinite(noteW) || (noteW as number) <= 0 || (noteW as number) > 4000) return false
  }
  // アイコンの名前は、アイコンの線（kind: icon）だけが持つ。決まった名前だけ（読み取りの文章に出る値）
  if (v.kind === 'icon' ? !isIconName(v.icon) : v.icon !== undefined) return false
  for (const k of Object.keys(v))
    if (!['kind', 'unit', 'box', 'color', 'placed', 'grid', 'icon'].includes(k)) return false
  return true
}

/** 要素の印（無い・形が違うなら null）。 */
export function semOf(el: unknown): Sem | null {
  if (!isObj(el) || !isObj(el.customData)) return null
  const s = el.customData.sem
  return isSem(s) ? s : null
}

// ---- 要素の検査 ----

export type ElementProblemReason =
  | 'not_object'
  | 'bad_id'
  | 'id_mismatch'
  | 'forbidden_type'
  | 'unknown_type'
  | 'bad_number'
  | 'bad_style'
  | 'bad_flag'
  | 'bad_index'
  | 'bad_link'
  | 'bad_ref'
  | 'bad_text'
  | 'bad_points'
  | 'bad_custom_data'
  | 'too_large'

export interface ElementProblem {
  reason: ElementProblemReason
  /** 要素の ID（読めたときだけ。決まりに合わない ID は入れない） */
  id?: string
  /** どの項目か */
  field?: string
}

/** fractional-indexing の印の形（Excalidraw の index）。 */
const INDEX_RE = /^[0-9A-Za-z]{1,128}$/

/**
 * 色として受け付ける形: #16進（3・4・6・8桁）、transparent、色の名前（英字だけ）、rgb()・hsl() の数だけの形。
 * 部屋に残った値は、公開リンクの絵・書き出し（SVG など）・ほかの人の画面に渡るので、ほかの文字（< > ; url( など）を通さない。
 * Excalidraw 0.18.1 が実際に書く形との照らしは T3a-5（画面で色を選んで送る試し）。
 */
export const COLOR_RE =
  /^(#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|transparent|[a-zA-Z]{3,20}|(rgb|rgba|hsl|hsla)\([0-9.%,\s/]{1,40}\))$/

/** Excalidraw 0.18.1 の書体の番号（FONT_FAMILY: 1 Virgil、2 Helvetica、3 Cascadia、5 Excalifont、6 Nunito、7 Lilita One、8 Comic Shanns、9 Liberation Sans）。人が選べる番号も通す */
export const EXCALIDRAW_FONT_FAMILIES: readonly number[] = [1, 2, 3, 5, 6, 7, 8, 9]

/** 見た目の項目の列挙（Excalidraw 0.18.1 の型から）。 */
const STYLE_ENUMS: Record<string, readonly string[]> = {
  strokeStyle: ['solid', 'dashed', 'dotted'],
  fillStyle: ['hachure', 'cross-hatch', 'solid', 'zigzag'],
  textAlign: ['left', 'center', 'right'],
  verticalAlign: ['top', 'middle', 'bottom'],
}

/** 大きさが負になりえない種類（線・矢印・手書きは点で形を持つ。それ以外の width・height は 0 以上） */
const BOX_TYPES = new Set(['rectangle', 'diamond', 'ellipse', 'text', 'frame'])

/** 見た目の項目を見る。合わない項目の名前を返す。 */
function styleProblems(v: Record<string, unknown>): { reason: 'bad_style' | 'bad_number'; field: string }[] {
  const out: { reason: 'bad_style' | 'bad_number'; field: string }[] = []
  for (const f of ['strokeColor', 'backgroundColor'] as const) {
    const c = v[f]
    if (c !== undefined && (typeof c !== 'string' || !COLOR_RE.test(c))) out.push({ reason: 'bad_style', field: f })
  }
  const range = (f: string, min: number, max: number) => {
    const n = v[f]
    if (n !== undefined && !(typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max))
      out.push({ reason: 'bad_number', field: f })
  }
  range('strokeWidth', 0, 64)
  range('opacity', 0, 100)
  range('roughness', 0, 10)
  for (const [f, allowed] of Object.entries(STYLE_ENUMS)) {
    const s = v[f]
    if (s !== undefined && (typeof s !== 'string' || !allowed.includes(s))) out.push({ reason: 'bad_style', field: f })
  }
  if (v.fontFamily !== undefined && !EXCALIDRAW_FONT_FAMILIES.includes(v.fontFamily as number))
    out.push({ reason: 'bad_style', field: 'fontFamily' })
  for (const f of ['startArrowhead', 'endArrowhead'] as const) {
    const a = v[f]
    if (a !== undefined && a !== null && (typeof a !== 'string' || !/^[a-z_]{1,32}$/.test(a)))
      out.push({ reason: 'bad_style', field: f })
  }
  const r = v.roundness
  if (r !== undefined && r !== null) {
    const ok =
      typeof r === 'object' &&
      !Array.isArray(r) &&
      [1, 2, 3].includes((r as Record<string, unknown>).type as number) &&
      ((r as Record<string, unknown>).value === undefined ||
        (typeof (r as Record<string, unknown>).value === 'number' &&
          ((r as Record<string, unknown>).value as number) >= 0 &&
          ((r as Record<string, unknown>).value as number) <= 1000))
    if (!ok) out.push({ reason: 'bad_style', field: 'roundness' })
  }
  if (typeof v.type === 'string' && BOX_TYPES.has(v.type))
    for (const f of ['width', 'height'] as const)
      if (typeof v[f] === 'number' && (v[f] as number) < 0) out.push({ reason: 'bad_number', field: f })
  return out
}

const utf8 = new TextEncoder()

function codePoints(s: string): number {
  let n = 0
  for (const _ of s) n++
  return n
}

function isSafeNumber(v: unknown, limit: number = BOARD_LIMITS.coordinate): boolean {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit
}

function checkBinding(v: unknown): boolean {
  if (v === null || v === undefined) return true
  if (!isObj(v)) return false
  return isElementId(v.elementId)
}

/**
 * 要素1つが決まりに合うか。key は持ち方のキー（配列の項目の `key`。与えたら、値の ID と同じかも見る）。
 * 合えば空の配列。部屋は、1つでも問題があれば更新をまるごと断る。画面のつなぎは、問題のある要素を送らない。
 * 消した印（isDeleted: true）も、同じ決まりで見る。
 */
export function checkElement(value: unknown, key?: string): ElementProblem[] {
  if (!isObj(value)) return [{ reason: 'not_object' }]
  const out: ElementProblem[] = []
  const id = isElementId(value.id) ? value.id : undefined
  const add = (reason: ElementProblemReason, field?: string) =>
    out.push({ reason, ...(id ? { id } : {}), ...(field ? { field } : {}) })
  if (!id) add('bad_id', 'id')
  if (key !== undefined && (!isElementId(key) || value.id !== key)) add('id_mismatch', 'id')
  if (typeof value.type === 'string' && FORBIDDEN_SET.has(value.type)) add('forbidden_type', 'type')
  else if (!isElementType(value.type)) add('unknown_type', 'type')
  for (const f of ['x', 'y', 'width', 'height'] as const) if (!isSafeNumber(value[f])) add('bad_number', f)
  // Excalidraw が同期と描き直しに使う番号。数でないと、画面のつなぎが「同期済みか」を見分けられない
  for (const f of ['version', 'versionNonce'] as const)
    if (typeof value[f] !== 'number' || !Number.isSafeInteger(value[f])) add('bad_number', f)
  // 文字の大きさと行の高さ（はみ出しの見積もりと、画面の描き方に使う）
  if (value.fontSize !== undefined && !(isSafeNumber(value.fontSize, 1000) && (value.fontSize as number) > 0))
    add('bad_number', 'fontSize')
  if (value.lineHeight !== undefined && !(isSafeNumber(value.lineHeight, 10) && (value.lineHeight as number) > 0))
    add('bad_number', 'lineHeight')
  if (value.angle !== undefined && !isSafeNumber(value.angle, 1000)) add('bad_number', 'angle')
  // 見た目の項目（色、線、不透明度、書体、そろえ方、丸み、矢印の先、大きさの向き）。レビュー（T3a-1）の中の1
  for (const p of styleProblems(value)) add(p.reason, p.field)
  if (typeof value.isDeleted !== 'boolean') add('bad_flag', 'isDeleted')
  if (value.index !== null && (typeof value.index !== 'string' || !INDEX_RE.test(value.index)))
    add('bad_index', 'index')
  if (value.link !== undefined && value.link !== null && !isSafeLink(value.link)) add('bad_link', 'link')
  // ほかの要素を指す ID。読み取りの文章に出る値なので、ID の形に限る
  for (const f of ['containerId', 'frameId'] as const) {
    const v = value[f]
    if (v !== undefined && v !== null && !isElementId(v)) add('bad_ref', f)
  }
  for (const f of ['startBinding', 'endBinding'] as const) if (!checkBinding(value[f])) add('bad_ref', f)
  if (value.groupIds !== undefined) {
    const g = value.groupIds
    if (!Array.isArray(g) || g.length > BOARD_LIMITS.refs || !g.every(isElementId)) add('bad_ref', 'groupIds')
  }
  if (value.boundElements !== undefined && value.boundElements !== null) {
    const b = value.boundElements
    const ok =
      Array.isArray(b) &&
      b.length <= BOARD_LIMITS.refs &&
      b.every((r) => isObj(r) && isElementId(r.id) && (r.type === 'text' || r.type === 'arrow'))
    if (!ok) add('bad_ref', 'boundElements')
  }
  for (const f of ['text', 'originalText'] as const) {
    const v = value[f]
    if (v === undefined) continue
    if (typeof v !== 'string' || codePoints(v) > BOARD_LIMITS.textChars) add('bad_text', f)
  }
  if (value.name !== undefined && value.name !== null) {
    if (typeof value.name !== 'string' || codePoints(value.name) > BOARD_LIMITS.nameChars) add('bad_text', 'name')
  }
  if (value.points !== undefined) {
    const p = value.points
    const ok =
      Array.isArray(p) &&
      p.length <= BOARD_LIMITS.points &&
      p.every((q) => Array.isArray(q) && q.length >= 2 && isSafeNumber(q[0]) && isSafeNumber(q[1]))
    if (!ok) add('bad_points', 'points')
  }
  if (value.customData !== undefined && value.customData !== null) {
    const c = value.customData
    const ok = isObj(c) && Object.keys(c).every((k) => k === 'sem') && (c.sem === undefined || isSem(c.sem))
    if (!ok) add('bad_custom_data', 'customData')
  }
  let size = 0
  try {
    size = utf8.encode(JSON.stringify(value)).length
  } catch {
    size = Number.POSITIVE_INFINITY // 循環など、JSON にできない値
  }
  if (size > BOARD_LIMITS.elementBytes) add('too_large')
  return out
}

/** 決まりに合う要素か（`checkElement` が空）。 */
export function isValidElement(value: unknown, key?: string): value is BoardElement {
  return checkElement(value, key).length === 0
}
