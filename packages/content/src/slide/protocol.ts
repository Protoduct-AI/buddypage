// 本体の画面と、中身のオリジンのスライドの枠（/slide.html）の間の知らせの形（SPEC_slides_ext_v02 の 6.2、TG-4）。
//
// 流れ: 本体が枠を作る（`slideFrameUrl`。`#` の後ろに枠ごとの乱数の印）→ 枠の糸が `ready` を1回 → 本体が `slide` を送る
// （**同じ枠に何度でも**。9.2 の H2）→ 枠の糸が、描くたびに `rendered`（`seq` つき）か `error`（`seq` つき）。
// `show` の枠は、決まったキーの名前（`key`）と、リンク（`open_link`）も送る。`edit`（TG-6）・`measure`（TG-8）の知らせの形も
// ここに置く（枠の糸の受け口は、その作業で足す）。
// `adjust`（微調整。SPEC_slides_ext_v03 の 6.2。TJ-2）: 本体は印つきの写しを送り、`hit`・`preview`・`text_start` を送る。枠の糸は
// 描くたびと `preview` の後に `layout`（箱の一覧 `ElBox`）、`hit` の答え、`text_end` を送る。**枠の言う数は、選ぶ・枠線を描く・
// 動かす量の元にだけ使う。ソースに入れる文字は、本体が確かめた数と決まった言葉から作る**（9.2 の J1）。
//
// - 枠は外へ何も取りに行かない。画像は、本体がその文書の添付だけをバイトで渡す（枠の糸が `blob:` にする）。
// - **枠から来る知らせは、全部「信用しないデータ」。** 本体は `parseSlideFrameMessage` を通した値だけを、文字としてだけ使う。
//   送り手の確かめ（`event.source` が自分の生きている枠の窓か、`event.origin === 'null'` か、2回目の読み込みを捨てるか）は、
//   本体の受け口（TG-5 の `slides/html/frame.ts`）の仕事。
// - 枠の糸も、本体から来たものを `parseSlideHostMessage` で確かめる（送り手が `window.parent` か、本体のオリジンかは、枠の糸の仕事）。
//
// このファイルは、ブラウザー（枠の糸と本体の画面）と Worker と Bun のどれからも読む。DOM も Node も使わない。

import { NONCE_PATTERN, newNonce, truncate, utf8Length } from '../protocol'

export { NONCE_PATTERN, newNonce }

/** スライドの枠の道。中身のオリジンが配るスライドの HTML は、これ1つだけ。 */
export const SLIDE_PATH = '/slide.html'

/** スライドの大きさ（CSS の px。5.4）。 */
export const SLIDE_WIDTH = 1280
export const SLIDE_HEIGHT = 720

const KiB = 1024
const MiB = 1024 * KiB

/**
 * 上限（5.2。仮の値）。部屋の決まり（`@app/slides` の limits.ts）と同じ数。中身の Worker は `@app/slides` を読まないので、
 * ここにも置く（枠の糸が、決まりより大きいものを受けないため）。
 */
export const SLIDE_LIMITS = {
  /**
   * 1枚のソース（UTF-8 のバイト）。部屋の上限は 256 KiB。`edit` の写しには文字の区間の印（`<!--bp:17-->`）が足されるので、
   * 枠が受けるのは、その分を見込んだ 1 MiB まで。
   */
  htmlBytes: 1 * MiB,
  /** 共通の CSS（UTF-8 のバイト）。 */
  cssBytes: 64 * KiB,
  /** 1枚が指す画像の数。 */
  images: 12,
  /** 枠へ渡す画像の合計（バイト）。越えた分は、本体が渡さない（灰色の箱）。 */
  imageBytes: 20 * MiB,
  /** `error` の1通の字数。 */
  errorChars: 2000,
  /** `open_link` の URL の字数。 */
  linkChars: 2048,
  /** `text` の前・後の文字の字数（UTF-16 の単位。ソースの上限と同じ数）。 */
  textChars: 256 * KiB,
  /** 文字の区間の番号の上限（これより大きい番号は捨てる）。 */
  runs: 100_000,
  /** `removed` の数の上限（越えたら、ここで止める）。 */
  removedMax: 1_000_000,
  /** 描いた結果の一覧（8.4）: 1枚の個数と、文字の合計。 */
  items: 400,
  itemChars: 20_000,
} as const

/**
 * 微調整（`adjust`）の上限（SPEC_slides_ext_v03 の 5.2・5.3。仮の値）。仮の見た目の数の範囲は `@app/shared` の html-style.ts の
 * `ADJUST_LIMITS` と同じ（中身の Worker は `@app/shared` を読まないので、ここにも置く）。
 */
export const SLIDE_ADJUST_LIMITS = {
  /** 1枚で微調整できる要素（印の番号 0〜399。401 個め以降は、枠が箱も `hit` も言わない）。 */
  els: 400,
  /** `ElBox.inside` の個数。これを越える要素は、401 個で切って送る（本体の照らしと合わず、消す・複製は断られる）。 */
  inside: 401,
  /** `hit` の答えの個数（深い方から）。 */
  hitEls: 16,
  /** `ElBox` の位置・大きさの絶対値の上限（CSS の px）。 */
  coord: 100_000,
  /** 祖先の拡大の上限。 */
  scale: 1_000,
  translate: 4000,
  posMin: -1280,
  posMax: 2560,
  sizeMin: 4,
  sizeMax: 2560,
} as const

export const SLIDE_MODES = ['show', 'edit', 'measure', 'adjust'] as const
export type SlideMode = (typeof SLIDE_MODES)[number]

/** 枠へ渡せる画像の種類（`blob:` にして `<img>` と CSS の `url()` に入れる）。 */
export const SLIDE_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/svg+xml',
] as const

/** 添付の ID（UUID か 32 桁の 16 進。`@app/shared` の html-runs.ts・`@app/editor` の ATTACHMENT_ID_RE と同じ形）。 */
export const ATTACHMENT_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/

/**
 * テーマの変数（5.3）。本体は `@app/slides` の `themeVars` の値を渡す。枠の糸は、名前と値の形がここに合うものだけを、
 * `:root` に CSSOM で置く（値から CSS の文字を作らない）。`--bp-font-sans`・`--bp-font-mono` は、枠の糸が自分で置く
 * （配る書体の名前。本体からは受けない）。
 */
export const SLIDE_VAR_RULES: Readonly<Record<string, RegExp>> = {
  '--bp-bg': /^#[0-9a-f]{6}$/,
  '--bp-text': /^#[0-9a-f]{6}$/,
  '--bp-muted': /^#[0-9a-f]{6}$/,
  '--bp-accent': /^#[0-9a-f]{6}$/,
  '--bp-on-accent': /^#[0-9a-f]{6}$/,
  // TG-1 の themeVars が足した、見出しの書体（ゴシックか等幅）。
  '--bp-heading-font': /^var\(--bp-font-(?:sans|mono)\)$/,
  '--bp-heading-weight': /^(?:500|700|800)$/,
  '--bp-space': /^(?:0|[1-9][0-9]{0,2})px$/,
  '--bp-radius': /^(?:0|[1-9][0-9]{0,2})px$/,
}
export const SLIDE_VAR_NAMES = Object.keys(SLIDE_VAR_RULES)

/** 枠の糸が自分で置く書体の変数（5.4。Inter ＋ Noto Sans JP と M PLUS 1 Code）。 */
export const SLIDE_FONT_VARS = {
  '--bp-font-sans': '"Inter", "Noto Sans JP", sans-serif',
  '--bp-font-mono': '"M PLUS 1 Code", monospace',
} as const

/** 1つの画像。`bytes` は写して渡しても、移して渡してもよい（6.2）。 */
export interface SlideImage {
  id: string
  type: (typeof SLIDE_IMAGE_TYPES)[number]
  bytes: ArrayBuffer
}

/** 本体 → 枠。同じ枠に何度でも（描き直しのたびに `seq` を進める）。 */
export interface SlideMessage {
  type: 'slide'
  nonce: string
  /** 描きの番号（0 以上の整数）。枠の糸の答えに付いて返る。 */
  seq: number
  mode: SlideMode
  /** ソース（`edit` のときは、文字の区間の番号のコメントを付けた写し）。 */
  html: string
  /** 共通の CSS。 */
  css: string
  /** テーマの変数（`SLIDE_VAR_RULES` の名前と形だけ）。 */
  vars: Record<string, string>
  images: SlideImage[]
}

/** 仮の見た目（`preview`）で当てる性質（決まった5つ。6.2）。 */
export interface SlidePreviewSet {
  translate?: [number, number]
  left?: number
  top?: number
  width?: number
  height?: number
}

/** 本体 → 枠（adjust）。押した点の印つき要素を聞く。`x`・`y` はスライドの座標（0〜1280・0〜720）。 */
export interface SlideHitRequest {
  type: 'hit'
  nonce: string
  seq: number
  /** 聞いた番号（答えに付いて返る）。 */
  id: number
  x: number
  y: number
}
/** 本体 → 枠（adjust）。その要素に仮の見た目を当てる（`el` が null なら、仮の見た目を消す）。ソースには触れない。 */
export interface SlidePreviewMessage {
  type: 'preview'
  nonce: string
  seq: number
  el: number | null
  set?: SlidePreviewSet
}
/** 本体 → 枠（adjust）。その要素の文字を打てるようにする（`x`・`y` があれば、その点に字の位置を置く）。 */
export interface SlideTextStartMessage {
  type: 'text_start'
  nonce: string
  seq: number
  el: number
  x?: number
  y?: number
  /** 字の位置（TJ-9b。区間の番号と、その区間の字の数（UTF-16）。`x`・`y` より先に使う。どちらも無ければ末尾）。 */
  sel?: SlideTextSel
  /** 打ちながらの書式（`rule`）で書いた直後（TJ-9d）。枠は、この後まだ何も打っていない時の Backspace を `key: 'undo'` にする。 */
  after_rule?: true
}
/** 字の位置・選んだ範囲（`run` は空の区間を含めた番号。`from`・`to` はその区間の字の数で 0〜長さ）。 */
export interface SlideTextSel {
  run: number
  from: number
  to: number
}
/** 本体 → 枠（adjust。TJ-9b）。`key` を受けたが何も変えなかった（枠は溜めた字を今の DOM に入れて続ける）。 */
export interface SlideKeyNoneMessage {
  type: 'key_none'
  nonce: string
  seq: number
}
export type SlideAdjustHostMessage = SlideHitRequest | SlidePreviewMessage | SlideTextStartMessage | SlideKeyNoneMessage
export type SlideHostMessage = SlideMessage | SlideAdjustHostMessage

/**
 * 箱の一覧の1つ（6.2。枠の糸が測る。全部「信用しないデータ」）。座標はスライドの CSS の px。
 * - `x`・`y`・`w`・`h`: 見えている箱（変形の後。`getBoundingClientRect`）。`lw`・`lh`: 並びの上の大きさ。
 * - `sx`・`sy`: 祖先の拡大（回転・ゆがみ・3D があれば 0）。`tr`: 計算した `translate`（px 2つ。読めなければ null）。
 * - `pf`: 親の並び方（flex の横・縦、grid、そのほか）。`c`・`bg`: `#rrggbb`（透けていれば `#rrggbbaa`）。
 * - `anch`: `translate` を付けると、中の `position: absolute`・`fixed` の子の基準が変わる（子が飛ぶ）恐れ。
 */
export interface ElBox {
  el: number
  /** この印を持つ DOM 要素の数（1 でなければ調整しない）。 */
  n: number
  /** 印つきの一番近い親。 */
  up: number | null
  /** この要素の中の印の番号（木の順）。 */
  inside: number[]
  x: number
  y: number
  w: number
  h: number
  lw: number
  lh: number
  d: 'block' | 'inline' | 'cell' | 'none'
  sx: number
  sy: number
  tr: [number, number] | null
  pos: 'static' | 'relative' | 'absolute' | 'fixed' | 'sticky'
  z: number | null
  pf: 'row' | 'col' | 'grid' | 'other'
  fs: number
  c: string
  bg: string | null
  txt: boolean
  anch: boolean
}
export const EL_BOX_DISPLAYS = ['block', 'inline', 'cell', 'none'] as const
export const EL_BOX_POSITIONS = ['static', 'relative', 'absolute', 'fixed', 'sticky'] as const
export const EL_BOX_PARENT_FLOWS = ['row', 'col', 'grid', 'other'] as const

/** `rendered` の、外したものの数（5.4）。 */
export interface SlideRemoved {
  /** スクリプト（`<script>`、`on…` の属性、`javascript:` の URL）。 */
  scripts: number
  /** 外から読むもの（外の画像・`@import`・`<link>`・`<iframe>` など）。 */
  external: number
  /** 渡されていない添付（灰色の箱にした）。 */
  missing: number
}

/** 描いた結果の一覧（8.4。TG-8 が測る。本体の確かめも TG-8）。 */
export type SlideColor = { hex: string; a: number }
export type SlideItem =
  | {
      t: 'rect'
      x: number
      y: number
      w: number
      h: number
      fill?: SlideColor
      stroke?: { c: SlideColor; w: number }
      radius?: number
      grad?: { angle: number; stops: { c: SlideColor; p: number }[] }
    }
  | {
      t: 'text'
      x: number
      y: number
      w: number
      h: number
      align: 'left' | 'center' | 'right'
      valign: 'top' | 'middle' | 'bottom'
      lineHeight: number
      runs: {
        s: string
        size: number
        bold?: true
        italic?: true
        mono?: true
        c: SlideColor
        link?: string
      }[]
    }
  | {
      t: 'image'
      x: number
      y: number
      w: number
      h: number
      id: string
      fit: 'cover' | 'contain' | 'fill'
      radius?: number
    }
  | { t: 'svg'; x: number; y: number; w: number; h: number; svg: string }
  | { t: 'line'; x1: number; y1: number; x2: number; y2: number; c: SlideColor; w: number }
export const SLIDE_LOSS_KINDS = [
  'gradient',
  'shadow',
  'transform',
  'filter',
  'clip',
  'blend',
  'pseudo',
  'font',
  'too_many',
] as const
export type SlideLoss = { kind: (typeof SLIDE_LOSS_KINDS)[number]; count: number }

/** `show` の枠が送るキーの名前（決まった名前だけ。押されたキーそのものは送らない）。 */
export const SHOW_KEYS = ['next', 'prev', 'first', 'last', 'close'] as const
/** `edit` の枠が送るキーの名前（4.3 の 8。TG-6）。 */
export const EDIT_KEYS = ['undo', 'redo'] as const
/**
 * adjust の枠が、字を打っている間に送るキーの名前（6.2。TJ-9b）。`seq` を必ず持つ。構造を変えるキー（enter〜shift_tab）と
 * 印のキー（bold・italic・link）。
 */
export const STRUCT_KEYS = [
  'enter',
  'shift_enter',
  'back_edge',
  'del_edge',
  'tab',
  'shift_tab',
  'bold',
  'italic',
  'link',
  'rule',
] as const
export type StructKeyName = (typeof STRUCT_KEYS)[number]
export type SlideKey = (typeof SHOW_KEYS)[number] | (typeof EDIT_KEYS)[number] | StructKeyName

/** 枠 → 本体。種類はこれだけ。ほかは捨てる。 */
export type SlideFrameMessage =
  | { type: 'ready'; nonce: string }
  | { type: 'rendered'; nonce: string; seq: number; overflow: boolean; removed: SlideRemoved }
  /** edit（TG-6）: 変わった文字の区間。 */
  | { type: 'text'; nonce: string; seq: number; run: number; before: string; after: string }
  /** edit（TG-6）: 打っている間の印。 */
  | { type: 'busy'; nonce: string; seq: number; on: boolean }
  /** measure（TG-8）: 描いた結果の一覧。 */
  | { type: 'measured'; nonce: string; seq: number; items: SlideItem[]; losses: SlideLoss[] }
  /** show: next・prev・first・last・close。edit（TG-6）: undo・redo。 */
  /** adjust（TJ-9b）: `STRUCT_KEYS` は `seq` つき（undo・redo も、adjust の枠は `seq` を付ける）。 */
  | { type: 'key'; nonce: string; key: SlideKey; seq?: number }
  /** adjust（TJ-9b）: 字の位置（変わった時。100 ms に1回まで）。1つの区間の中でなければ `run` は null。 */
  | { type: 'sel'; nonce: string; seq: number; run: number | null; from: number; to: number }
  | { type: 'open_link'; nonce: string; url: string }
  /** 描けなかった（枠の糸は DOM を空にした）。 */
  | { type: 'error'; nonce: string; seq: number; message: string }
  /** adjust: 箱の一覧（描いた後と、`preview` の後。100 ms に1回まで）。 */
  | { type: 'layout'; nonce: string; seq: number; items: ElBox[] }
  /** adjust: `hit` の答え。押した点の印つき要素（深い方から。16 個まで）。 */
  | { type: 'hit'; nonce: string; seq: number; id: number; els: number[] }
  /** adjust: 文字を打つのをやめた（Esc か、焦点が外れた）。 */
  | { type: 'text_end'; nonce: string; seq: number }
  /**
   * adjust（TJ-9d）: 書式を残した貼り付け（8.5 の 11）。ここでは鍵の名前と `seq` だけを見て、中身は確かめずに渡す。
   * 本体は `pasteBody` で取り出して `validatePaste`（J18）に通してから使う。
   */
  | { type: 'paste'; nonce: string; seq: number; plain: unknown; lossy: unknown; over: unknown; blocks: unknown }

/** `paste` の中身（確かめる前。鍵は `type`・`seq`・`plain`・`lossy`・`over`・`blocks` だけ）。`validatePaste` に渡す形。 */
export interface SlidePasteRaw {
  type: 'paste'
  seq: number
  plain: unknown
  lossy: unknown
  over: unknown
  blocks: unknown
}

/** `paste` の知らせから、`validatePaste` に渡す中身を取り出す（`nonce` を除く）。 */
export const pasteBody = (m: Extract<SlideFrameMessage, { type: 'paste' }>): SlidePasteRaw => ({
  type: 'paste',
  seq: m.seq,
  plain: m.plain,
  lossy: m.lossy,
  over: m.over,
  blocks: m.blocks,
})

export const SLIDE_FRAME_MESSAGE_TYPES = [
  'ready',
  'rendered',
  'text',
  'busy',
  'measured',
  'key',
  'open_link',
  'error',
  'layout',
  'hit',
  'text_end',
  'sel',
  'paste',
] as const
/** `seq` を持つ知らせ（本体は、`seq` がその枠の今の描きでなければ使わない。6.2）。`key` の `seq` は別に見る。 */
export const SEQ_MESSAGE_TYPES = [
  'rendered',
  'text',
  'busy',
  'measured',
  'error',
  'layout',
  'hit',
  'text_end',
  'sel',
  'paste',
] as const

/**
 * 枠の URL。`contentOrigin` はオリジンだけ（道・問い・`#` なし）。印は `#` の後ろ（依頼に載らないので、中身の Worker にも
 * ログにも届かない）。
 */
export function slideFrameUrl(contentOrigin: string, nonce: string): string {
  if (!NONCE_PATTERN.test(nonce)) throw new Error('slideFrameUrl: the nonce must be 32 lowercase hex characters')
  const origin = new URL(contentOrigin)
  if (origin.origin !== contentOrigin) throw new Error('slideFrameUrl: contentOrigin must be an origin only')
  return `${contentOrigin}${SLIDE_PATH}#${nonce}`
}

/** 新しい枠の印と URL（本体の受け口が使う）。 */
export function newSlideFrame(contentOrigin: string): { nonce: string; url: string } {
  const nonce = newNonce()
  return { nonce, url: slideFrameUrl(contentOrigin, nonce) }
}

const isSeq = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const isMode = (v: unknown): v is SlideMode => typeof v === 'string' && (SLIDE_MODES as readonly string[]).includes(v)
const isImageType = (v: unknown): v is SlideImage['type'] =>
  typeof v === 'string' && (SLIDE_IMAGE_TYPES as readonly string[]).includes(v)

/** テーマの変数の問題（空なら通る）。 */
export function slideVarsProblem(vars: unknown): string | null {
  if (!isPlainObject(vars)) return 'vars must be an object'
  for (const [k, v] of Object.entries(vars)) {
    const rule = Object.hasOwn(SLIDE_VAR_RULES, k) ? SLIDE_VAR_RULES[k] : undefined
    if (!rule) return `unknown variable ${k.slice(0, 40)}`
    if (typeof v !== 'string' || !rule.test(v)) return `bad value for ${k}`
  }
  return null
}

/** 画像の並びの問題（空なら通る）。 */
function imagesProblem(images: unknown): string | null {
  if (!Array.isArray(images)) return 'images must be an array'
  if (images.length > SLIDE_LIMITS.images) return `more than ${SLIDE_LIMITS.images} images`
  const ids = new Set<string>()
  let total = 0
  for (const im of images) {
    if (!isPlainObject(im)) return 'bad image'
    const id = own(im, 'id')
    const type = own(im, 'type')
    const bytes = own(im, 'bytes')
    if (typeof id !== 'string' || !ATTACHMENT_ID.test(id)) return 'bad image id'
    if (ids.has(id)) return 'the same image id twice'
    ids.add(id)
    if (!isImageType(type)) return 'bad image type'
    if (!(bytes instanceof ArrayBuffer)) return 'image bytes must be an ArrayBuffer'
    total += bytes.byteLength
  }
  if (total > SLIDE_LIMITS.imageBytes) return 'the images are larger than 20 MiB in total'
  return null
}

/**
 * 本体が送る `slide` を作る。形と大きさを、送る前に確かめる（だめなら例外）。
 * 送るときは `postMessage(msg, contentOrigin でなく '*')`（枠は不透明なオリジン）。画像のバイトは写しても移してもよい。
 */
export function slideMessage(
  nonce: string,
  seq: number,
  mode: SlideMode,
  html: string,
  css: string,
  vars: Record<string, string>,
  images: SlideImage[],
): SlideMessage {
  if (!NONCE_PATTERN.test(nonce)) throw new Error('slideMessage: bad nonce')
  if (!isSeq(seq)) throw new Error('slideMessage: bad seq')
  if (!isMode(mode)) throw new Error('slideMessage: unknown mode')
  if (typeof html !== 'string' || utf8Length(html) > SLIDE_LIMITS.htmlBytes) throw new Error('slideMessage: bad html')
  if (typeof css !== 'string' || utf8Length(css) > SLIDE_LIMITS.cssBytes) throw new Error('slideMessage: bad css')
  const vp = slideVarsProblem(vars)
  if (vp) throw new Error(`slideMessage: ${vp}`)
  const ip = imagesProblem(images)
  if (ip) throw new Error(`slideMessage: ${ip}`)
  return {
    type: 'slide',
    nonce,
    seq,
    mode,
    html,
    css,
    vars: { ...vars },
    images: images.map((im) => ({ id: im.id, type: im.type, bytes: im.bytes })),
  }
}

const isEl = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < SLIDE_ADJUST_LIMITS.els
const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const isSlideX = (v: unknown): v is number => inRange(v, 0, SLIDE_WIDTH)
const isSlideY = (v: unknown): v is number => inRange(v, 0, SLIDE_HEIGHT)
const A = SLIDE_ADJUST_LIMITS

/** 仮の見た目の値を確かめて、決まった欄だけの新しい値にする。だめなら null。知らない欄は写さない。 */
function parsePreviewSet(v: unknown): SlidePreviewSet | null {
  if (!isPlainObject(v)) return null
  const out: SlidePreviewSet = {}
  const tr = own(v, 'translate')
  if (tr !== undefined) {
    if (!Array.isArray(tr) || tr.length !== 2) return null
    const [x, y] = tr as unknown[]
    if (!inRange(x, -A.translate, A.translate) || !inRange(y, -A.translate, A.translate)) return null
    out.translate = [x, y]
  }
  for (const k of ['left', 'top'] as const) {
    const n = own(v, k)
    if (n === undefined) continue
    if (!inRange(n, A.posMin, A.posMax)) return null
    out[k] = n
  }
  for (const k of ['width', 'height'] as const) {
    const n = own(v, k)
    if (n === undefined) continue
    if (!inRange(n, A.sizeMin, A.sizeMax)) return null
    out[k] = n
  }
  return out
}

const isRun = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < SLIDE_LIMITS.runs
const isOffset = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= SLIDE_LIMITS.textChars

/** 字の位置を確かめる（`from` ≦ `to`）。だめなら null。 */
function parseTextSel(v: unknown): SlideTextSel | null {
  if (!isPlainObject(v)) return null
  const run = own(v, 'run')
  const from = own(v, 'from')
  const to = own(v, 'to')
  if (!isRun(run) || !isOffset(from) || !isOffset(to) || from > to) return null
  return { run, from, to }
}

/** adjust の1通（`hit`・`preview`・`text_start`・`key_none`）を確かめる。だめなら null。 */
function parseAdjustHostMessage(data: Record<string, unknown>, nonce: string): SlideAdjustHostMessage | null {
  const type = own(data, 'type')
  const seq = own(data, 'seq')
  if (!isSeq(seq)) return null
  switch (type) {
    case 'hit': {
      const id = own(data, 'id')
      const x = own(data, 'x')
      const y = own(data, 'y')
      if (!isSeq(id) || !isSlideX(x) || !isSlideY(y)) return null
      return { type, nonce, seq, id, x, y }
    }
    case 'preview': {
      const el = own(data, 'el')
      if (el !== null && !isEl(el)) return null
      const raw = own(data, 'set')
      if (raw === undefined || el === null) return { type, nonce, seq, el }
      const set = parsePreviewSet(raw)
      return set === null ? null : { type, nonce, seq, el, set }
    }
    case 'text_start': {
      const el = own(data, 'el')
      const x = own(data, 'x')
      const y = own(data, 'y')
      const rawSel = own(data, 'sel')
      const afterRule = own(data, 'after_rule')
      if (!isEl(el)) return null
      if (afterRule !== undefined && afterRule !== true) return null
      const out: SlideTextStartMessage = { type, nonce, seq, el }
      if (afterRule === true) out.after_rule = true
      if (rawSel !== undefined) {
        const sel = parseTextSel(rawSel)
        if (sel === null) return null
        out.sel = sel
      }
      if (x === undefined && y === undefined) return out
      if (!isSlideX(x) || !isSlideY(y)) return null
      out.x = x
      out.y = y
      return out
    }
    case 'key_none':
      return { type, nonce, seq }
    default:
      return null
  }
}

/** 本体が送る `hit` を作る（だめなら例外）。送り方は `slide` と同じ（`'*'`。受け手が送り手と印を確かめる）。 */
export function hitRequest(nonce: string, seq: number, id: number, x: number, y: number): SlideHitRequest {
  const m = NONCE_PATTERN.test(nonce) ? parseAdjustHostMessage({ type: 'hit', seq, id, x, y }, nonce) : null
  if (m?.type !== 'hit') throw new Error('hitRequest: bad value')
  return m
}

/** 本体が送る `preview` を作る（だめなら例外）。`el` が null なら、仮の見た目を消す。 */
export function previewMessage(
  nonce: string,
  seq: number,
  el: number | null,
  set?: SlidePreviewSet,
): SlidePreviewMessage {
  const data: Record<string, unknown> = { type: 'preview', seq, el }
  if (set !== undefined) data.set = set
  const m = NONCE_PATTERN.test(nonce) ? parseAdjustHostMessage(data, nonce) : null
  if (m?.type !== 'preview' || (set !== undefined && el !== null && m.set === undefined))
    throw new Error('previewMessage: bad value')
  return m
}

/** 本体が送る `text_start` を作る（だめなら例外）。 */
export function textStartMessage(
  nonce: string,
  seq: number,
  el: number,
  x?: number,
  y?: number,
  sel?: SlideTextSel,
  afterRule?: boolean,
): SlideTextStartMessage {
  const data: Record<string, unknown> = { type: 'text_start', seq, el }
  if (afterRule === true) data.after_rule = true
  if (x !== undefined || y !== undefined) {
    data.x = x
    data.y = y
  }
  if (sel !== undefined) data.sel = sel
  const m = NONCE_PATTERN.test(nonce) ? parseAdjustHostMessage(data, nonce) : null
  if (m?.type !== 'text_start' || (sel !== undefined && m.sel === undefined))
    throw new Error('textStartMessage: bad value')
  return m
}

/** 本体が送る `key_none` を作る（だめなら例外）。 */
export function keyNoneMessage(nonce: string, seq: number): SlideKeyNoneMessage {
  const m = NONCE_PATTERN.test(nonce) ? parseAdjustHostMessage({ type: 'key_none', seq }, nonce) : null
  if (m?.type !== 'key_none') throw new Error('keyNoneMessage: bad value')
  return m
}

const HEX_COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/
const isCoord = (v: unknown): v is number => inRange(v, -A.coord, A.coord)
const isSize = (v: unknown): v is number => inRange(v, 0, A.coord)
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v)
/** 印の番号（`inside` の中。401 個め以降の要素の番号も入る）。 */
const isMark = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < SLIDE_LIMITS.removedMax

/** 箱の一覧の1つを確かめて、決まった欄だけの新しい値にする。だめなら null。 */
export function parseElBox(v: unknown): ElBox | null {
  if (!isPlainObject(v)) return null
  const g = (k: string) => own(v, k)
  const el = g('el')
  const n = g('n')
  const up = g('up')
  const inside = g('inside')
  if (!isEl(el) || typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > SLIDE_LIMITS.removedMax) return null
  if (up !== null && !isEl(up)) return null
  if (!Array.isArray(inside) || inside.length > A.inside || !inside.every(isMark)) return null
  const [x, y, w, h, lw, lh] = ['x', 'y', 'w', 'h', 'lw', 'lh'].map(g)
  if (!isCoord(x) || !isCoord(y) || !isSize(w) || !isSize(h) || !isSize(lw) || !isSize(lh)) return null
  const d = g('d')
  const pos = g('pos')
  const pf = g('pf')
  if (!oneOf(EL_BOX_DISPLAYS, d) || !oneOf(EL_BOX_POSITIONS, pos) || !oneOf(EL_BOX_PARENT_FLOWS, pf)) return null
  const sx = g('sx')
  const sy = g('sy')
  if (!inRange(sx, 0, A.scale) || !inRange(sy, 0, A.scale)) return null
  const tr = g('tr')
  let trOut: [number, number] | null = null
  if (tr !== null) {
    if (!Array.isArray(tr) || tr.length !== 2 || !isCoord(tr[0]) || !isCoord(tr[1])) return null
    trOut = [tr[0], tr[1]]
  }
  const z = g('z')
  if (z !== null && !(typeof z === 'number' && Number.isSafeInteger(z))) return null
  const fs = g('fs')
  const c = g('c')
  const bg = g('bg')
  if (!isSize(fs) || typeof c !== 'string' || !HEX_COLOR.test(c)) return null
  if (bg !== null && !(typeof bg === 'string' && HEX_COLOR.test(bg))) return null
  const txt = g('txt')
  const anch = g('anch')
  if (typeof txt !== 'boolean' || typeof anch !== 'boolean') return null
  return {
    el,
    n,
    up,
    inside: [...inside],
    x,
    y,
    w,
    h,
    lw,
    lh,
    d,
    sx,
    sy,
    tr: trOut,
    pos,
    z,
    pf,
    fs,
    c,
    bg,
    txt,
    anch,
  }
}

/**
 * 本体からの1通を確かめる（枠の糸の側）。だめなら null（捨てる）。印・種類・`seq`・`mode`・大きさ・テーマの変数の名前と
 * 形・画像の ID と種類と大きさを見る。返す値には、決まった欄だけを写す。
 * adjust の `hit`（番号・スライドの座標）・`preview`（印の番号と、決まった5つの性質の範囲）・`text_start` も、ここで確かめる。
 * どの枠の mode で使うか（adjust だけ）と、`seq` が今の描きか、は枠の糸の仕事。
 */
export function parseSlideHostMessage(data: unknown, nonce: string): SlideHostMessage | null {
  if (!isPlainObject(data)) return null
  if (!NONCE_PATTERN.test(nonce) || own(data, 'nonce') !== nonce) return null
  if (own(data, 'type') !== 'slide') return parseAdjustHostMessage(data, nonce)
  const seq = own(data, 'seq')
  const mode = own(data, 'mode')
  const html = own(data, 'html')
  const css = own(data, 'css')
  const vars = own(data, 'vars')
  const images = own(data, 'images')
  if (!isSeq(seq) || !isMode(mode)) return null
  if (typeof html !== 'string' || html.length > SLIDE_LIMITS.htmlBytes || utf8Length(html) > SLIDE_LIMITS.htmlBytes)
    return null
  if (typeof css !== 'string' || css.length > SLIDE_LIMITS.cssBytes || utf8Length(css) > SLIDE_LIMITS.cssBytes)
    return null
  if (slideVarsProblem(vars) !== null || imagesProblem(images) !== null) return null
  const v: Record<string, string> = {}
  for (const [k, val] of Object.entries(vars as Record<string, string>)) v[k] = val
  const ims = (images as Record<string, unknown>[]).map((im) => ({
    id: own(im, 'id') as string,
    type: own(im, 'type') as SlideImage['type'],
    bytes: own(im, 'bytes') as ArrayBuffer,
  }))
  return { type: 'slide', nonce, seq, mode, html, css, vars: v, images: ims }
}

const PASTE_KEYS: readonly string[] = ['type', 'nonce', 'seq', 'plain', 'lossy', 'over', 'blocks']

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? Math.min(v, SLIDE_LIMITS.removedMax) : null

/**
 * 枠からの1通を確かめて、使ってよい形の新しい値にする。だめなら null（捨てる）。
 * - 印が `nonce` と同じでないもの、種類が決まったもの以外、欄の型が違うものは、捨てる。
 * - `seq` を渡したら、`seq` を持つ知らせ（rendered・text・busy・measured・error）は、その `seq` のものだけを通す（6.2）。
 * - `rendered`: `overflow` は真偽、`removed` の3つは 0 以上の整数（100 万で止める）。
 * - `text`: 番号は 0〜10万未満の整数、前・後は文字（256 Ki 字まで）。`busy`: 真偽。
 * - `key`: 決まった名前だけ（show の5つと edit の2つと adjust の 11 個。どちらの枠から来たものを使うかは、本体が枠の mode で
 *   決める）。adjust の 11 個は `seq` が要る。`seq` があれば、渡した `seq` と同じものだけ。
 * - `sel`: 区間の番号（null なら `from`・`to` は 0）と、0 以上で `from` ≦ `to` の字の数。
 * - `open_link`: http・https・mailto だけ。ユーザー名・パスワードつき、2,048 字を越えるもの、読めないものは捨てる。
 * - `error`: 文字だけ。2,000 字で切る。
 * - `measured`: **まだ通さない**（一覧の確かめ（8.4）は TG-8 が足す。それまでは捨てる）。
 * - `layout`: `ElBox` を 400 個まで（`parseElBox`。番号の重なりは捨てる）。`hit`: 聞いた番号と、印の番号 16 個まで。`text_end`: 印だけ。
 * - `paste`（TJ-9d）: 鍵の名前と `seq` だけ。中身は確かめずに渡す（本体が `validatePaste` で確かめる）。
 * 知らない欄は写さない。
 */
export function parseSlideFrameMessage(data: unknown, nonce: string, seq?: number): SlideFrameMessage | null {
  if (!isPlainObject(data)) return null
  if (!NONCE_PATTERN.test(nonce) || own(data, 'nonce') !== nonce) return null
  const type = own(data, 'type')
  if (typeof type !== 'string') return null
  let s = 0
  if ((SEQ_MESSAGE_TYPES as readonly string[]).includes(type)) {
    const got = own(data, 'seq')
    if (!isSeq(got)) return null
    if (seq !== undefined && got !== seq) return null
    s = got
  }
  switch (type) {
    case 'ready':
      return { type, nonce }
    case 'rendered': {
      const overflow = own(data, 'overflow')
      const removed = own(data, 'removed')
      if (typeof overflow !== 'boolean' || !isPlainObject(removed)) return null
      const scripts = count(own(removed, 'scripts'))
      const external = count(own(removed, 'external'))
      const missing = count(own(removed, 'missing'))
      if (scripts === null || external === null || missing === null) return null
      return { type, nonce, seq: s, overflow, removed: { scripts, external, missing } }
    }
    case 'text': {
      const run = own(data, 'run')
      const before = own(data, 'before')
      const after = own(data, 'after')
      if (typeof run !== 'number' || !Number.isInteger(run) || run < 0 || run >= SLIDE_LIMITS.runs) return null
      if (typeof before !== 'string' || before.length > SLIDE_LIMITS.textChars) return null
      if (typeof after !== 'string' || after.length > SLIDE_LIMITS.textChars) return null
      return { type, nonce, seq: s, run, before, after }
    }
    case 'busy': {
      const on = own(data, 'on')
      return typeof on === 'boolean' ? { type, nonce, seq: s, on } : null
    }
    case 'key': {
      const key = own(data, 'key')
      if (typeof key !== 'string' || !([...SHOW_KEYS, ...EDIT_KEYS, ...STRUCT_KEYS] as readonly string[]).includes(key))
        return null
      const ks = own(data, 'seq')
      const struct = (STRUCT_KEYS as readonly string[]).includes(key)
      if (ks === undefined) return struct ? null : { type, nonce, key: key as SlideKey }
      if (!isSeq(ks) || (seq !== undefined && ks !== seq)) return null
      return { type, nonce, key: key as SlideKey, seq: ks }
    }
    case 'paste': {
      // 鍵は決まった物だけ（知らない鍵があれば知らせごと捨てる。J18）。中身は本体の `validatePaste` が確かめる
      if (!Object.keys(data).every((k) => PASTE_KEYS.includes(k))) return null
      return {
        type,
        nonce,
        seq: s,
        plain: own(data, 'plain'),
        lossy: own(data, 'lossy'),
        over: own(data, 'over'),
        blocks: own(data, 'blocks'),
      }
    }
    case 'sel': {
      const run = own(data, 'run')
      const from = own(data, 'from')
      const to = own(data, 'to')
      if (run !== null && !isRun(run)) return null
      if (!isOffset(from) || !isOffset(to) || from > to) return null
      if (run === null && (from !== 0 || to !== 0)) return null
      return { type, nonce, seq: s, run, from, to }
    }
    case 'open_link': {
      const u = own(data, 'url')
      const url = typeof u === 'string' ? safeSlideLink(u) : null
      return url === null ? null : { type, nonce, url }
    }
    case 'error': {
      const m = own(data, 'message')
      if (typeof m !== 'string') return null
      return { type, nonce, seq: s, message: truncate(m, SLIDE_LIMITS.errorChars) }
    }
    case 'layout': {
      const items = own(data, 'items')
      if (!Array.isArray(items) || items.length > SLIDE_ADJUST_LIMITS.els) return null
      const out: ElBox[] = []
      const seen = new Set<number>()
      for (const it of items) {
        const box = parseElBox(it)
        if (box === null || seen.has(box.el)) return null
        seen.add(box.el)
        out.push(box)
      }
      return { type, nonce, seq: s, items: out }
    }
    case 'hit': {
      const id = own(data, 'id')
      const els = own(data, 'els')
      if (!isSeq(id) || !Array.isArray(els) || els.length > SLIDE_ADJUST_LIMITS.hitEls || !els.every(isEl)) return null
      return { type, nonce, seq: s, id, els: [...els] }
    }
    case 'text_end':
      return { type, nonce, seq: s }
    default:
      // 'measured' を含む（TG-8 まで捨てる）。
      return null
  }
}

/**
 * スライドから開いてよいリンクか（http・https・mailto だけ。H11・文書の書き出しと同じ）。よければ、直した形（`URL.href`）。
 * 相対の道（`#…`、`/x`）は、どこへも開かない（null）。
 */
export function safeSlideLink(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > SLIDE_LIMITS.linkChars) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return null
  if (url.username !== '' || url.password !== '') return null
  if (url.href.length > SLIDE_LIMITS.linkChars) return null
  return url.href
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** 自分の持ち物（プロトタイプから来たものは読まない）。 */
const own = (o: Record<string, unknown>, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined)
