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
import { ATTACHMENT_NODE_TYPES, isAttachmentId, listTabs, tabBody } from '@app/editor'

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

const ATTACHMENT_NODES = new Set<string>(ATTACHMENT_NODE_TYPES)

/**
 * 文書（エディターの形）の中の、添付を指す節（画像とファイル。TD-2 で `file` を足した。`ATTACHMENT_NODE_TYPES`）が
 * 指している添付の ID（重なりなし、並びは出てきた順）。全部のタブを見る。段1の素の文字の形の文書には、添付は無い（空）。
 * 部屋の写し（room/snapshot.ts の `versionImageRefs`）が版の添付の行を決めるのと、部屋の読む口の `images`（取り消しと
 * 片づけの確かめ）が使う。**ここに無い節の添付は、版に写らず（公開リンクに出ない）、片づけで消える。**
 * ハッシュから作った形（32桁）だけを返す（UUID の形の ID は、この経路では作らないので、行が無い）。
 */
export function attachmentRefsIn(doc: Y.Doc): string[] {
  const seen = new Set<string>()
  const walk = (el: Y.XmlElement | Y.XmlFragment) => {
    for (const child of el.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue
      if (ATTACHMENT_NODES.has(child.nodeName)) {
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

// =============================================================================================
// ファイル（動画・PDF・そのほか。TD-1。SPEC_files_v02 の 5.2・5.3・5.5・6.2）
// =============================================================================================
//
// 画像の決まり（上の `sniffImage`・`ATTACHMENT_MAX_BYTES`・`cleanFileName`）は変えない。ファイルの経路（`PUT /files`、
// 後で TD-6 の `PUT /mcp/upload`）は、ここの `sniffFile` で種類を決める。画像の5つは、ここでも画像（`sniffImage` を通す）。
// **受ける・断るの一覧は、ここにだけ書く**（lib/attachments.test.ts が全部を通す）。

const MIB = 1024 * 1024
/** 1つのファイルの技術の上限（段1）。Free のゾーンの本文の上限 100 MB の内（SPEC 5.5）。 */
export const FILE_MAX_BYTES = 95 * MIB
/** 種類を決めるのに読む頭の長さ。 */
export const FILE_SNIFF_BYTES = 4096

/** ファイルの分け方: 画像（今の画像と同じ）・PDF・動画・そのほか。 */
export type FileClass = 'image' | 'pdf' | 'video' | 'file'
export type VideoMediaType = 'video/mp4' | 'video/quicktime' | 'video/webm'
export const VIDEO_MEDIA_TYPES: readonly VideoMediaType[] = ['video/mp4', 'video/quicktime', 'video/webm']
/** ファイルの経路で行に入る種類の全部（画像の5つ、PDF、動画の3つ、そのほか）。 */
export type FileMediaType = ImageMediaType | 'application/pdf' | VideoMediaType | 'application/octet-stream'

/** 中身で断る理由（415）。 */
export type RefusedContent = 'markup' | 'executable'
export type FileSniff =
  | { ok: true; mediaType: FileMediaType; fileClass: FileClass }
  | { ok: false; reason: RefusedContent }

/** 中身が HTML・SVG に見える頭（空白と BOM を飛ばした後。大文字と小文字を分けない）。 */
export const REFUSED_MARKUP_HEADS: readonly string[] = [
  '<!doctype html',
  '<html',
  '<head',
  '<body',
  '<script',
  '<iframe',
  '<svg',
  '<?xml',
]

/** 実行ファイルの頭（バイト 0 から）。Mach-O は4つの印（32/64 ビット、両方の向き）。 */
export const REFUSED_EXECUTABLE_HEADS: readonly (readonly number[])[] = [
  [0x4d, 0x5a], // MZ（Windows の PE・DOS）
  [0x7f, 0x45, 0x4c, 0x46], // \x7fELF
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O 32（大きい方から）
  [0xfe, 0xed, 0xfa, 0xcf], // Mach-O 64（大きい方から）
  [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32（小さい方から）
  [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64（小さい方から）
  [0x23, 0x21], // #!（スクリプト）
]

/**
 * 名前の終わりで断るもの（415）。`dmg`・`pkg`・`apk`・`ipa`・`iso`・`deb`・`rpm` は断らない（SPEC 5.2 の仮の決め。
 * 断りたくなったら、ここに足すだけ）。
 */
export const REFUSED_EXTENSIONS: ReadonlySet<string> = new Set([
  'html',
  'htm',
  'xhtml',
  'shtml',
  'svg',
  'svgz',
  'js',
  'mjs',
  'exe',
  'dll',
  'scr',
  'msi',
  'bat',
  'cmd',
  'com',
  'pif',
  'ps1',
  'vbs',
  'vbe',
  'jse',
  'wsf',
  'wsh',
  'hta',
  'jar',
  'lnk',
  'reg',
  'app',
  'command',
  'sh',
])

/** MP4 の仲間で、動画として受ける主の種類（`ftyp` の後の4字）。`3gp`・`3g2` で始まるものも動画。 */
export const MP4_VIDEO_BRANDS: ReadonlySet<string> = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'iso7',
  'iso8',
  'iso9',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'dash',
  'MSNV',
])

/** 空白（HTML の決まりの空白と、縦のタブ）。 */
const isSpace = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x0b

/** BOM と空白を飛ばした頭を、小文字の字にする（UTF-16 は2バイトずつ読む。ASCII の外の字は '?' にする）。 */
function textHead(bytes: Uint8Array, max: number): string {
  let unit = 1
  let little = false
  let at = 0
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) at = 3
  else if (startsWith(bytes, [0xff, 0xfe])) {
    unit = 2
    little = true
    at = 2
  } else if (startsWith(bytes, [0xfe, 0xff])) {
    unit = 2
    at = 2
  }
  const code = (i: number) =>
    unit === 1 ? bytes[i]! : little ? bytes[i]! | (bytes[i + 1]! << 8) : (bytes[i]! << 8) | bytes[i + 1]!
  while (at + unit <= bytes.length && isSpace(code(at))) at += unit
  let out = ''
  while (at + unit <= bytes.length && out.length < max) {
    const c = code(at)
    out += c < 0x80 ? String.fromCharCode(c).toLowerCase() : '?'
    at += unit
  }
  return out
}

/** WebM: EBML の頭（1A 45 DF A3）の中に、DocType（42 82）が `webm` の要素がある（WHATWG の決め方）。 */
function isWebm(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return false
  const end = Math.min(bytes.length, FILE_SNIFF_BYTES)
  for (let i = 4; i + 2 < end; i++) {
    if (bytes[i] !== 0x42 || bytes[i + 1] !== 0x82) continue
    // 長さ（EBML の可変長の数）。頭のビットの位置で長さが決まる。
    const first = bytes[i + 2]!
    let width = 1
    while (width <= 8 && (first & (0x80 >> (width - 1))) === 0) width++
    if (width > 8 || i + 2 + width > end) return false
    let size = first & (0xff >> width)
    for (let k = 1; k < width; k++) size = size * 256 + bytes[i + 2 + k]!
    const from = i + 2 + width
    if (size < 4 || from + 4 > end) return false
    return ascii(bytes, from, from + 4) === 'webm'
  }
  return false
}

/**
 * 中身の頭のバイトから、ファイルの種類を決める（SPEC 5.2。申告の種類と名前は使わない）。
 * 1. 断る: HTML・SVG に見えるもの、実行ファイル。
 * 2. 画像の5つ（`sniffImage`。今のまま）。
 * 3. PDF（`%PDF-`）、MP4 の仲間の動画（`ftyp` と主の種類）、QuickTime（`qt  `）、WebM。
 * 4. どれでもなければ、そのほか（`application/octet-stream`）。`M4A `・`heic`・Matroska などは、ここ。
 * 渡すのは頭の `FILE_SNIFF_BYTES` まででよい（短いファイルは全部）。
 */
export function sniffFile(bytes: Uint8Array): FileSniff {
  if (REFUSED_EXECUTABLE_HEADS.some((sig) => startsWith(bytes, sig))) return { ok: false, reason: 'executable' }
  const head = textHead(bytes, 16)
  if (REFUSED_MARKUP_HEADS.some((m) => head.startsWith(m))) return { ok: false, reason: 'markup' }
  const image = sniffImage(bytes)
  if (image) return { ok: true, mediaType: image, fileClass: 'image' }
  if (bytes.length >= 5 && ascii(bytes, 0, 5) === '%PDF-')
    return { ok: true, mediaType: 'application/pdf', fileClass: 'pdf' }
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12)
    if (brand === 'qt  ') return { ok: true, mediaType: 'video/quicktime', fileClass: 'video' }
    if (MP4_VIDEO_BRANDS.has(brand) || brand.startsWith('3gp') || brand.startsWith('3g2')) {
      return { ok: true, mediaType: 'video/mp4', fileClass: 'video' }
    }
  }
  if (isWebm(bytes)) return { ok: true, mediaType: 'video/webm', fileClass: 'video' }
  return { ok: true, mediaType: 'application/octet-stream', fileClass: 'file' }
}

/** 行の種類から、分け方。 */
export function fileClassOf(mediaType: string): FileClass {
  if ((IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType)) return 'image'
  if ((VIDEO_MEDIA_TYPES as readonly string[]).includes(mediaType)) return 'video'
  if (mediaType === 'application/pdf') return 'pdf'
  return 'file'
}

/** 名前の最後の終わり（小文字。無ければ ''）。 */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** 名前の終わりで断るか（掃除した後の名前で見る）。 */
export function refusedByName(name: string): boolean {
  return REFUSED_EXTENSIONS.has(extensionOf(name))
}

/** 掃除した名前が空のときの名前。 */
export const FALLBACK_FILE_NAME = 'file'

/**
 * 上げる時の名前を掃除する（SPEC 5.3）: 制御文字、道の区切り（`/`、`\`）、向きを変える文字（U+202A〜202E、
 * U+2066〜2069。あわせて U+200E・U+200F・U+061C の向きの印）を除く。前後の空白と点を除く。200 字まで。空なら `file`。
 */
export function cleanUploadName(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return FALLBACK_FILE_NAME
  const trimEnds = (s: string) => s.replace(/^[\s.]+|[\s.]+$/gu, '')
  // 制御文字・道の区切り・向きを変える文字
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を取り除くための文字の組
  const UNSAFE = /[\u0000-\u001f\u007f-\u009f/\\\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/gu
  const cleaned = trimEnds(raw.replace(UNSAFE, ''))
  const cut = trimEnds([...cleaned].slice(0, ATTACHMENT_NAME_MAX).join(''))
  return cut === '' ? FALLBACK_FILE_NAME : cut
}

// ---------------------------------------------------------------------------------------------
// 返す種類の表（SPEC 6.2）。本体のオリジンから `inline` で返すのは、画像と動画だけ。**PDF はいつも
// `application/octet-stream` と `attachment`**（S5）。公開リンクの添付（TD-5）も、この表を使う。
// ---------------------------------------------------------------------------------------------

/** RFC 5987・6266 の `filename*` の値（`UTF-8''` と、英数字と `-._~` のほかを全部 % で書いたもの）。 */
export function encodeFilenameStar(name: string): string {
  const escaped = encodeURIComponent(name).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  )
  return `UTF-8''${escaped}`
}

const IMAGE_EXT: Record<ImageMediaType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

export interface Delivery {
  contentType: string
  contentDisposition: string
}

/**
 * 添付の答えの `Content-Type` と `Content-Disposition`（SPEC 6.2 の表）。
 * - 画像・動画: 行の種類、`inline`（`download` なら `attachment` と名前）。
 * - PDF・そのほか（知らない種類も）: `application/octet-stream` と `attachment` と名前（いつも）。
 * - 名前: ファイルは行の名前（無ければ `file`）。**画像は行の名前を出さない**（今の決まり）ので、`image-<ID の頭8字>.<種類>`。
 */
export function deliveryOf(
  row: { mediaType: string; fileName: string | null; id: string },
  download: boolean,
): Delivery {
  const fileClass = fileClassOf(row.mediaType)
  const name =
    fileClass === 'image'
      ? `image-${row.id.slice(0, 8)}.${IMAGE_EXT[row.mediaType as ImageMediaType]}`
      : (row.fileName ?? FALLBACK_FILE_NAME)
  const attachment = `attachment; filename*=${encodeFilenameStar(name)}`
  if (fileClass === 'image' || fileClass === 'video') {
    return { contentType: row.mediaType, contentDisposition: download ? attachment : 'inline' }
  }
  return { contentType: 'application/octet-stream', contentDisposition: attachment }
}
