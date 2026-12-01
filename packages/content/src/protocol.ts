// 本体の画面と、中身のオリジンの枠（runner）の間の知らせの形（SPEC v07 4.1、3b 章の V2）。
//
// 流れ: 本体が新しい枠を作る（`runnerUrl`。`#` の後ろに枠ごとの乱数の印）→ runner が `ready` を1回 → 本体が、その枠に
// `render`（形とソース）を1回だけ → runner が `rendered`（高さ。高さが変わるたびに、また送る）・`error`・`open_link`。
//
// **枠から来る知らせは、全部「信用しないデータ」。** 本体は `parseFrameMessage` を通した値だけを使い、文字としてだけ出す。
// 送り手の確かめ（`event.source` が自分の生きている枠の窓か、捨てた枠か、渡した後の `ready` で捨てるか）は、本体の画面の
// 仕事（TP-4）。ここでは、1通の形と大きさと印だけを見る。
//
// このファイルは、ブラウザー（runner と本体の画面）と Worker のどちらからも読む。DOM も Node も使わない。

/** runner の道。中身のオリジンが配る HTML は、これ1つだけ。 */
export const RUNNER_PATH = '/runner.html'

/** ページの形（SPEC v07 4.1）。 */
export const PAGE_FORMATS = ['html', 'react', 'svg', 'mermaid'] as const
export type PageFormat = (typeof PAGE_FORMATS)[number]

export const isPageFormat = (v: unknown): v is PageFormat =>
  typeof v === 'string' && (PAGE_FORMATS as readonly string[]).includes(v)

/** 枠ごとの印: 16 バイトの乱数の 16 進（小文字 32 字）。 */
export const NONCE_PATTERN = /^[0-9a-f]{32}$/

/** 上限（SPEC v07 4.1・4.3。仮の値）。 */
export const LIMITS = {
  /** `error` の1通の字数。越えた分は切る。 */
  errorChars: 2000,
  /** 1つの枠から受ける `error` の数（runner も、これより多くは送らない。本体も、これより多くは出さない）。 */
  errorMessages: 100,
  /** `open_link` の URL の字数。越えたら捨てる。 */
  linkChars: 2048,
  /** ソースの大きさ（UTF-8 のバイト）。部屋の決まりと同じ（TP-2）。 */
  sourceBytes: 1024 * 1024,
  /** `rendered` の高さ（CSS の px）。越えたら、ここで止める。 */
  maxHeight: 100_000,
  /** `image`（図の絵。SVG の文字）の字数（UTF-16 の単位）。越えたら捨てる（T2b-12。仮の値）。 */
  imageChars: 4_000_000,
} as const

/** 絵の色の組（T2b-12。文書の図を、画面の明るさに合わせて描く）。 */
export const RENDER_THEMES = ['light', 'dark'] as const
export type RenderTheme = (typeof RENDER_THEMES)[number]


/** 本体 → 枠。1つの枠に1回だけ。 */
export interface RenderMessage {
  type: 'render'
  nonce: string
  format: PageFormat
  source: string
  /**
   * 文書の図（T2b-12）だけ: 描いた絵を `image` で返してほしい。`mermaid` の形のときだけ効く。本体は、返った絵を
   * **信用しないデータ**として、`data:` の画像としてだけ使う（HTML として入れない。SPEC v08 の X16）。
   */
  reply?: 'image'
  /** 文書の図だけ: 色の組。無ければ明るい組。 */
  theme?: RenderTheme
}

/** `renderMessage` の任意の欄。 */
export interface RenderOptions {
  reply?: 'image'
  theme?: RenderTheme
}

/** 枠 → 本体。種類はこの4つだけ。ほかは捨てる。 */
export type FrameMessage =
  | { type: 'ready'; nonce: string }
  | { type: 'rendered'; nonce: string; height: number }
  | { type: 'error'; nonce: string; message: string }
  | { type: 'open_link'; nonce: string; url: string }
  /** T2b-12: 描いた図の絵（SVG の文字）。`reply: 'image'` を頼んだときだけ来る。中身は信用しない。 */
  | { type: 'image'; nonce: string; svg: string; width: number; height: number }

export const FRAME_MESSAGE_TYPES = ['ready', 'rendered', 'error', 'open_link', 'image'] as const

/** 新しい印。`crypto.getRandomValues` は、ブラウザーと Worker と Bun のどれにもある。 */
export function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 枠の URL。`contentOrigin` はオリジンだけ（道・問い・`#` なし）。印は `#` の後ろ（依頼に載らないので、中身の Worker にも
 * ログにも届かない）。
 */
export function runnerUrl(contentOrigin: string, nonce: string): string {
  if (!NONCE_PATTERN.test(nonce)) throw new Error('runnerUrl: the nonce must be 32 lowercase hex characters')
  const origin = new URL(contentOrigin)
  if (origin.origin !== contentOrigin) throw new Error('runnerUrl: contentOrigin must be an origin only')
  return `${contentOrigin}${RUNNER_PATH}#${nonce}`
}

/** 本体が送る `render` を作る。形とソースの大きさを、送る前に確かめる。 */
export function renderMessage(
  nonce: string,
  format: PageFormat,
  source: string,
  options: RenderOptions = {},
): RenderMessage {
  if (!NONCE_PATTERN.test(nonce)) throw new Error('renderMessage: bad nonce')
  if (!isPageFormat(format)) throw new Error('renderMessage: unknown format')
  if (typeof source !== 'string') throw new Error('renderMessage: source must be a string')
  if (utf8Length(source) > LIMITS.sourceBytes) throw new Error('renderMessage: source is larger than 1 MiB')
  const msg: RenderMessage = { type: 'render', nonce, format, source }
  if (options.reply !== undefined) {
    if (options.reply !== 'image' || format !== 'mermaid') throw new Error('renderMessage: image replies are for mermaid only')
    msg.reply = 'image'
  }
  if (options.theme !== undefined) {
    if (!(RENDER_THEMES as readonly string[]).includes(options.theme)) throw new Error('renderMessage: unknown theme')
    msg.theme = options.theme
  }
  return msg
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** 自分の持ち物（プロトタイプから来たものは読まない）。 */
const own = (o: Record<string, unknown>, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined)

/**
 * 枠からの1通を確かめて、使ってよい形の新しい値にする。だめなら null（捨てる）。
 * - 印が `nonce` と同じでないもの、種類が4つ以外のもの、欄の型が違うものは、捨てる。
 * - `error`: 文字だけ。2,000 字で切る。
 * - `rendered`: 有限の数だけ。0〜10万で止め、整数にする。
 * - `open_link`: http・https だけ。ユーザー名・パスワードつき、2,048 字を越えるもの、読めないものは捨てる。
 * - `image`（T2b-12）: 文字で、`<svg` で始まり（前の空白は許す）、400 万字まで。幅と高さは 1〜10万の有限の数。
 *   **中身は確かめない**（スクリプト入りでもよい。本体は `data:` の画像としてだけ使い、画像の SVG はスクリプトも外の
 *   読み込みも動かない）。
 * 知らない欄は写さない（返す値には、決まった欄だけ）。
 */
export function parseFrameMessage(data: unknown, nonce: string): FrameMessage | null {
  if (!isPlainObject(data)) return null
  if (!NONCE_PATTERN.test(nonce) || own(data, 'nonce') !== nonce) return null
  const type = own(data, 'type')
  switch (type) {
    case 'ready':
      return { type, nonce }
    case 'rendered': {
      const h = own(data, 'height')
      if (typeof h !== 'number' || !Number.isFinite(h)) return null
      return { type, nonce, height: Math.round(Math.min(Math.max(h, 0), LIMITS.maxHeight)) }
    }
    case 'error': {
      const m = own(data, 'message')
      if (typeof m !== 'string') return null
      return { type, nonce, message: truncate(m, LIMITS.errorChars) }
    }
    case 'open_link': {
      const u = own(data, 'url')
      const url = typeof u === 'string' ? safeLink(u) : null
      return url === null ? null : { type, nonce, url }
    }
    case 'image': {
      const svg = own(data, 'svg')
      const w = own(data, 'width')
      const h = own(data, 'height')
      if (typeof svg !== 'string' || svg.length > LIMITS.imageChars || !/^\s*<svg[\s>/]/.test(svg)) return null
      const size = (v: unknown) =>
        typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= LIMITS.maxHeight ? Math.round(v) : null
      const width = size(w)
      const height = size(h)
      if (width === null || height === null) return null
      return { type, nonce, svg, width, height }
    }
    default:
      return null
  }
}

/** 外へ開いてよいリンクか。よければ、直した形（`URL.href`）。 */
export function safeLink(raw: string): string | null {
  if (raw.length > LIMITS.linkChars) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username !== '' || url.password !== '') return null
  if (url.href.length > LIMITS.linkChars) return null
  return url.href
}

/** サロゲートの組を割らずに、`max` 字（UTF-16 の単位）以内に切る。 */
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  let end = max
  const code = s.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return s.slice(0, end)
}

/** UTF-8 にしたときのバイト数（壊れたサロゲートは、置き換えの文字の3バイト）。 */
export function utf8Length(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4
        i++
      } else n += 3
    } else n += 3
  }
  return n
}
