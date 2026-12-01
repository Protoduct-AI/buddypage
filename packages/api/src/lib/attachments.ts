// 文書の添付（画像）の決まり（T2a-7。SPEC v05 3章 T2a-7、6章「画像」、v04 の T1-5a の行・10.2a）。
//
// **添付の ID（文書の中の画像が指すもの）は、中身の SHA-256 の頭の32字（16進）**。
// - `@app/editor` の決まり（ATTACHMENT_ID_RE: UUID か 32桁の16進）に合う。外の URL は、そもそも形が合わない。
// - 同じ文書の中で、同じ中身は同じ ID（上げ直しても増えない）。ID から行を引くのは、いつも「その文書の行」だけ
//   （ほかの文書の ID を文書に書き込まれても、その文書に同じ中身の行が無ければ、何も出ない）。
// - **複製した写しは、元と同じ ID のまま画像が写る**（版の中身も、添付の行の中身のハッシュも、そのまま写るため）。
//   T2a-1 のレビューの持ち越し（写しの画像が元の文書の添付を指したまま）は、この決めで消える。
// - 128ビットの頭なので、同じ文書の中で、違う中身が同じ ID になることは、実際には起きない（起きても、その文書の
//   中だけの話。ほかの文書の中身は引かない）。
//
// 行の持ち方（表 `attachments`。SPEC v04 5.1）:
// - 上げた添付は、**下書きの行**（`version_no` が空）。文書ごとに、中身1つにつき1行。完全に消すときと、取り消し
//   （T2b-5。どの版にも今の中身にも無い画像だけ。routes/attachments.ts）のときに消える。画面・エージェントが今の文書の
//   画像を読むときは、この行を引く。
// - 版を写すとき、**その版の中身が指している画像の分だけ**、下書きの行から版の行を足す（room/snapshot.ts）。
//   公開リンクは、その版の行だけを返す（「その版の添付だけ」）。前の版の画像は、中身が指していれば引き継がれる。
// - 複製は、元の版の行を、写しの版1の行と、写しの下書きの行に写す（routes/artifacts.ts）。
//
// 守り:
// - 足すのは、ごみ箱にも、完全に消している最中（`PURGE_CLAIMED`）にも無い文書だけ（行を足す文の中で
//   `deleted_at IS NULL` を確かめる。足すと落ちる見張りのテスト lib/trash.fix64.test.ts）。
// - 種類は、中身の頭のバイトで決める（申告の Content-Type・名前は信じない）。**SVG は受けない**（スクリプトを
//   含められるため。画面は <img> でしか描かないが、直接開かれたときの守りを重ねる）。
// - 返すときは、種類を行の値（確かめたもの）にし、CSP の sandbox（middleware/security-headers.ts）と nosniff を付ける。

import * as Y from 'yjs'
import { isAttachmentId, listTabs, tabBody } from '@app/editor'

/** 1つの添付の大きさの上限（仮）。 */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
/** 1つの文書に上げられる添付（中身の種類）の数の上限（仮）。 */
export const ATTACHMENTS_PER_DOC = 300
/** 名前の長さの上限（記録だけ。答えと画面には出さない）。 */
export const ATTACHMENT_NAME_MAX = 200

/** 受ける画像の種類（中身の頭のバイトで決める）。 */
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif'
export const IMAGE_MEDIA_TYPES: readonly ImageMediaType[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v)
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to))

/**
 * 中身の頭のバイトから、画像の種類を決める。受けない種類（SVG、HTML、PDF、名前だけの画像など）は null。
 * - PNG: 89 50 4E 47 0D 0A 1A 0A
 * - JPEG: FF D8 FF
 * - GIF: "GIF87a" / "GIF89a"
 * - WebP: "RIFF" ???? "WEBP"
 * - AVIF: ???? "ftyp" に続く主の種類が "avif" か "avis"
 */
export function sniffImage(bytes: Uint8Array): ImageMediaType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (bytes.length >= 6 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) return 'image/gif'
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  return null
}

/** 中身のハッシュ（16進64字）から、添付の ID（頭の32字）。 */
export function attachmentIdOf(contentHash: string): string {
  return contentHash.slice(0, 32)
}

/**
 * 添付の ID に当たる中身のハッシュの範囲（`lo <= content_hash < hi`）。索引（文書, ハッシュ）で引けるように、
 * 頭が同じ文字の範囲で書く（16進の字は、どれも 'g' より前）。ID の形は、呼ぶ側が確かめる。
 */
export function hashRangeOf(attachmentId: string): { lo: string; hi: string } {
  return { lo: attachmentId, hi: `${attachmentId}g` }
}

/** 32桁の16進（ハッシュから作った添付の ID）か。 */
export const ATTACHMENT_REF_RE = /^[0-9a-f]{32}$/

/**
 * 文書（エディターの形）の中の画像が指している添付の ID（重なりなし、並びは出てきた順）。全部のタブを見る。
 * 段1の素の文字の形の文書には、画像は無い（空）。部屋の写し（room/snapshot.ts）が、版の添付の行を決めるのに使う。
 * ハッシュから作った形（32桁）だけを返す（UUID の形の ID は、この経路では作らないので、行が無い）。
 */
export function imageRefsIn(doc: Y.Doc): string[] {
  const seen = new Set<string>()
  const walk = (el: Y.XmlElement | Y.XmlFragment) => {
    for (const child of el.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue
      if (child.nodeName === 'image') {
        const ref = child.getAttribute('attachment')
        if (typeof ref === 'string' && isAttachmentId(ref)) {
          const lower = ref.toLowerCase()
          if (ATTACHMENT_REF_RE.test(lower)) seen.add(lower)
        }
      }
      walk(child)
    }
  }
  for (const tab of listTabs(doc)) walk(tabBody(doc, tab.id))
  return [...seen]
}

/** 名前（記録用）。制御文字を除き、長さを切る。空なら null。 */
export function cleanFileName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を取り除くための文字の組
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (cleaned === '') return null
  return [...cleaned].slice(0, ATTACHMENT_NAME_MAX).join('')
}
