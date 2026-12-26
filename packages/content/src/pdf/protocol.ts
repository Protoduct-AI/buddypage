// 本体の画面と、中身のオリジンの PDF の枠（/pdf.html）の間の知らせの形（SPEC_files_v02 の 8.3、TD-3）。
//
// 流れ: 本体が新しい枠を作る（`pdfFrameUrl`。`#` の後ろに枠ごとの乱数の印）→ 枠の `load` の後に、本体が `open`
// （PDF のバイト列。写さずに移す＝transfer）を1回だけ → 枠が `ready`（ページ数）か `error`。そのあと本体は `goto`・
// `zoom`・`fit` を送れ、枠は今のページが変わるたびと、命令を受けるたびに `page` を返す。
//
// - 枠は外へ何も取りに行かない。PDF のバイト列は、本体が自分のオリジンから取って渡す（中身の Worker は利用者のファイルを見ない）。
// - **枠から来る知らせは、全部「信用しないデータ」。** 本体は `parsePdfFrameMessage` を通した値だけを使う。送り手の確かめ
//   （`event.source` が自分の生きている枠の窓か、`event.origin === 'null'` か）は、本体の受け口（web の pdf-frame-host.ts）の仕事。
// - 枠の側も、本体から来たものを `parsePdfHostMessage` で確かめる（送り手が `window.parent` かは、枠の仕事）。
//
// このファイルは、ブラウザー（枠と本体の画面）と Worker のどちらからも読む。DOM も Node も使わない。
// ページの枠（runner）の形は ../protocol.ts。印の形と作り方は、そちらと同じものを使う。

import { NONCE_PATTERN, newNonce } from '../protocol'

export { NONCE_PATTERN, newNonce }

/** PDF の枠の道。中身のオリジンが配る PDF の HTML は、これ1つだけ。 */
export const PDF_PATH = '/pdf.html'

const MiB = 1024 * 1024

/** 上限（SPEC_files_v02 の 4.2・5.5。仮の値）。 */
export const PDF_LIMITS = {
  /** 中で開く PDF の大きさの上限（バイト）。越えるものは、中では開かず、名前とダウンロードだけ（画面の仕事）。 */
  maxBytes: 50 * MiB,
  /** ページ数の上限。越えるものは、枠が `error`（`too_many_pages`）を返す。 */
  maxPages: 2000,
  /** ブロックが見えた時に自動で読む大きさの上限。越えるものは「開く」を押した時（画面の仕事）。 */
  autoOpenBytes: 20 * MiB,
  /** 拡大の倍率の下限・上限（1 = PDF の 1pt を CSS の 1px）。 */
  minScale: 0.25,
  maxScale: 4,
} as const

/** 「縮める」「広げる」の段（画面の道具の列が使う）。 */
export const PDF_ZOOM_STEPS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]

/**
 * 枠が返す失敗の理由。これ4つだけ（8.3）。`no_worker` は、枠の中で Worker を作れない・Worker の束を読めないとき
 * （主の糸で解く逃げ道は入れない。本体は名前・大きさ・ダウンロードのカードにする）。
 */
export const PDF_ERROR_REASONS = ['password', 'broken', 'too_many_pages', 'no_worker'] as const
export type PdfErrorReason = (typeof PDF_ERROR_REASONS)[number]

/** 本体 → 枠。 */
export type PdfHostMessage =
  /** PDF のバイト列。1つの枠に1回だけ（2回目からは捨てる）。`data` は transfer で渡す。 */
  | { type: 'open'; nonce: string; data: ArrayBuffer }
  /** そのページへ移る（1 から）。 */
  | { type: 'goto'; nonce: string; page: number }
  /** 倍率を決める（`PDF_LIMITS.minScale`〜`maxScale`）。 */
  | { type: 'zoom'; nonce: string; scale: number }
  /** 枠の幅に合わせる。 */
  | { type: 'fit'; nonce: string }

/** 枠 → 本体。種類はこの3つだけ。ほかは捨てる。 */
export type PdfFrameMessage =
  /** 開けた。ページ数（1〜2,000）。 */
  | { type: 'ready'; nonce: string; pages: number }
  /** 今のページ（1〜ページ数）と、今の倍率。ページが変わるたびと、`goto`・`zoom`・`fit` を受けるたびに来る。 */
  | { type: 'page'; nonce: string; page: number; scale: number }
  /** 開けなかった。この後、知らせは来ない。 */
  | { type: 'error'; nonce: string; reason: PdfErrorReason }

export const PDF_FRAME_MESSAGE_TYPES = ['ready', 'page', 'error'] as const
export const PDF_HOST_MESSAGE_TYPES = ['open', 'goto', 'zoom', 'fit'] as const

/**
 * 枠の URL。`contentOrigin` はオリジンだけ（道・問い・`#` なし）。印は `#` の後ろ（依頼に載らないので、中身の Worker にも
 * ログにも届かない）。
 */
export function pdfFrameUrl(contentOrigin: string, nonce: string): string {
  if (!NONCE_PATTERN.test(nonce)) throw new Error('pdfFrameUrl: the nonce must be 32 lowercase hex characters')
  const origin = new URL(contentOrigin)
  if (origin.origin !== contentOrigin) throw new Error('pdfFrameUrl: contentOrigin must be an origin only')
  return `${contentOrigin}${PDF_PATH}#${nonce}`
}

const checkNonce = (nonce: string, who: string) => {
  if (!NONCE_PATTERN.test(nonce)) throw new Error(`${who}: bad nonce`)
}

/** 倍率を、上限・下限の中に収める（有限でなければ null）。 */
export function clampScale(scale: number): number | null {
  if (typeof scale !== 'number' || !Number.isFinite(scale)) return null
  return Math.min(Math.max(scale, PDF_LIMITS.minScale), PDF_LIMITS.maxScale)
}

/** 今の倍率から、1段縮めた・広げた倍率（段の外にいるときは、いちばん近い次の段）。 */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const s = clampScale(scale) ?? 1
  const eps = 1e-6
  if (direction > 0) return PDF_ZOOM_STEPS.find((z) => z > s + eps) ?? PDF_LIMITS.maxScale
  return [...PDF_ZOOM_STEPS].reverse().find((z) => z < s - eps) ?? PDF_LIMITS.minScale
}

/**
 * 本体が送る `open` を作る。空のもの、`PDF_LIMITS.maxBytes` を越えるもの、ArrayBuffer でないものは、送る前に断る（例外）。
 * 送るときは `postMessage(msg, '*', [msg.data])`（写さずに移す。送った後、本体の側の ArrayBuffer は 0 バイトになる）。
 *
 * **TD-4 への引き継ぎ: 本体 → 枠だけは宛先が `'*'`。** 枠は `sandbox="allow-scripts"` で、オリジンが不透明（"null"）なので、
 * 宛先のオリジンを書けない。そのため本体の受け口（web の pdf-frame-host.ts）は、次を守る:
 * (1) `open` は、自分が作った枠の `load` の後に、1回だけ送る（`iframe.contentWindow` に。2回目の `load` では送らない）。
 * (2) 殻の CSP の frame-src は中身のオリジンだけ（枠の中で別の文書に移っても、`load` の先は中身のオリジンの文書だけ）。
 * (3) 枠から来るものは `event.source === 自分の枠の窓` と `event.origin === 'null'` を見てから `parsePdfFrameMessage` に通す。
 */
export function pdfOpenMessage(nonce: string, data: ArrayBuffer): Extract<PdfHostMessage, { type: 'open' }> {
  checkNonce(nonce, 'pdfOpenMessage')
  if (!(data instanceof ArrayBuffer)) throw new Error('pdfOpenMessage: data must be an ArrayBuffer')
  if (data.byteLength === 0) throw new Error('pdfOpenMessage: the PDF is empty')
  if (data.byteLength > PDF_LIMITS.maxBytes) throw new Error('pdfOpenMessage: the PDF is larger than 50 MiB')
  return { type: 'open', nonce, data }
}

export function pdfGotoMessage(nonce: string, page: number): Extract<PdfHostMessage, { type: 'goto' }> {
  checkNonce(nonce, 'pdfGotoMessage')
  if (!Number.isInteger(page) || page < 1 || page > PDF_LIMITS.maxPages) throw new Error('pdfGotoMessage: bad page')
  return { type: 'goto', nonce, page }
}

export function pdfZoomMessage(nonce: string, scale: number): Extract<PdfHostMessage, { type: 'zoom' }> {
  checkNonce(nonce, 'pdfZoomMessage')
  const s = clampScale(scale)
  if (s === null) throw new Error('pdfZoomMessage: bad scale')
  return { type: 'zoom', nonce, scale: s }
}

export function pdfFitMessage(nonce: string): Extract<PdfHostMessage, { type: 'fit' }> {
  checkNonce(nonce, 'pdfFitMessage')
  return { type: 'fit', nonce }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** 自分の持ち物（プロトタイプから来たものは読まない）。 */
const own = (o: Record<string, unknown>, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined)

const isPdfErrorReason = (v: unknown): v is PdfErrorReason =>
  typeof v === 'string' && (PDF_ERROR_REASONS as readonly string[]).includes(v)

/**
 * 枠からの1通を確かめて、使ってよい形の新しい値にする。だめなら null（捨てる）。
 * - 印が `nonce` と同じでないもの、種類が3つ以外のもの、欄の型が違うものは、捨てる。
 * - `ready`: ページ数は 1〜2,000 の整数。
 * - `page`: ページは 1〜`pages`（分からなければ 2,000）の整数。倍率は下限〜上限の有限の数。
 * - `error`: 理由は4つのどれか。
 * 知らない欄は写さない（返す値には、決まった欄だけ）。
 */
export function parsePdfFrameMessage(data: unknown, nonce: string, pages?: number): PdfFrameMessage | null {
  if (!isPlainObject(data)) return null
  if (!NONCE_PATTERN.test(nonce) || own(data, 'nonce') !== nonce) return null
  const type = own(data, 'type')
  switch (type) {
    case 'ready': {
      const n = own(data, 'pages')
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > PDF_LIMITS.maxPages) return null
      return { type, nonce, pages: n }
    }
    case 'page': {
      const p = own(data, 'page')
      const s = own(data, 'scale')
      const max = pages ?? PDF_LIMITS.maxPages
      if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > max) return null
      if (typeof s !== 'number' || !Number.isFinite(s) || s < PDF_LIMITS.minScale || s > PDF_LIMITS.maxScale)
        return null
      return { type, nonce, page: p, scale: s }
    }
    case 'error': {
      const r = own(data, 'reason')
      return isPdfErrorReason(r) ? { type, nonce, reason: r } : null
    }
    default:
      return null
  }
}

/**
 * 本体からの1通を確かめる（枠の側）。だめなら null（捨てる）。
 * - `open`: ArrayBuffer で、空でなく、`PDF_LIMITS.maxBytes` 以下。
 * - `goto`: 1〜2,000 の整数。`zoom`: 有限の数（下限・上限に収める）。`fit`: 欄なし。
 */
export function parsePdfHostMessage(data: unknown, nonce: string): PdfHostMessage | null {
  if (!isPlainObject(data)) return null
  if (!NONCE_PATTERN.test(nonce) || own(data, 'nonce') !== nonce) return null
  const type = own(data, 'type')
  switch (type) {
    case 'open': {
      const d = own(data, 'data')
      if (!(d instanceof ArrayBuffer) || d.byteLength === 0 || d.byteLength > PDF_LIMITS.maxBytes) return null
      return { type, nonce, data: d }
    }
    case 'goto': {
      const p = own(data, 'page')
      if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > PDF_LIMITS.maxPages) return null
      return { type, nonce, page: p }
    }
    case 'zoom': {
      const s = clampScale(own(data, 'scale') as number)
      return s === null ? null : { type, nonce, scale: s }
    }
    case 'fit':
      return { type, nonce }
    default:
      return null
  }
}

/** 新しい枠の印と URL（本体の受け口が使う）。 */
export function newPdfFrame(contentOrigin: string): { nonce: string; url: string } {
  const nonce = newNonce()
  return { nonce, url: pdfFrameUrl(contentOrigin, nonce) }
}

/**
 * 枠の側の、受ける・捨てるの決め（frame.ts が使う。DOM を使わないので、単体のテストで確かめる。TD-3 のレビュー1回目の必須2）。
 * 枠の今の様子: `opened` は `open` を受けたか、`finished` は `error` を返して止まったか、`replyOrigin` は最初の `open` の
 * `event.origin`（宛先）。
 */
export interface PdfFrameGate {
  opened: boolean
  finished: boolean
  replyOrigin: string | null
}

/**
 * 本体のオリジンとして受けてよいか: `http:` か `https:` のオリジンだけ（道・問い・`#` なし）。不透明なオリジン（`'null'`）、
 * `'*'`、ほかの形（`file:`・`data:`・`blob:` など）は受けない（宛先にできない・本体でない）。
 */
export function isAcceptableHostOrigin(origin: unknown): origin is string {
  if (typeof origin !== 'string' || !/^https?:\/\/[^/?#\s]+$/.test(origin)) return false
  try {
    return new URL(origin).origin === origin
  } catch {
    return false
  }
}

/**
 * 本体からの1通（`parsePdfHostMessage` を通した後の種類）を、受けるか。
 * - 送り手が `window.parent` でなければ捨てる（`fromParent` は `event.source === window.parent`）。止まった枠も捨てる。
 * - `open`: まだ開いていなくて、送り手のオリジンが `isAcceptableHostOrigin` のときだけ。2回目の `open` は捨てる。
 * - ほかの命令: 開いた後に、最初の `open` と同じオリジンからだけ。
 */
export function pdfFrameAccepts(
  gate: PdfFrameGate,
  from: { fromParent: boolean; origin: string },
  type: PdfHostMessage['type'],
): 'open' | 'command' | null {
  if (!from.fromParent || gate.finished) return null
  if (type === 'open') return !gate.opened && isAcceptableHostOrigin(from.origin) ? 'open' : null
  if (!gate.opened || gate.replyOrigin === null || from.origin !== gate.replyOrigin) return null
  return 'command'
}

/**
 * 枠が返す知らせの宛先（`window.parent.postMessage(msg, 宛先)`）。最初の `open` の `event.origin` だけで、**`'*'` には
 * ならない**。開く前・宛先が受けてよいオリジンでないときは null（送らない）。
 */
export function pdfFrameReplyTarget(gate: PdfFrameGate): string | null {
  if (!gate.opened || !isAcceptableHostOrigin(gate.replyOrigin)) return null
  return gate.replyOrigin
}
