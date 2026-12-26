// 書き出し（T2b-10）の材料: 部屋の文書（Y.Doc）から、タブごとの中身（素の JSON）を読み、画像とメンションの ID を集め、
// 画像のバイトを確かめる。DOM も通信も使わない（テストで、そのまま確かめられる）。
//
// - 中身は、その人の画面がつないでいる部屋の文書（今の版）。部屋が書いた形のまま読む（@app/editor の docModel）。
// - 画像は、決まりのとおり、その文書の添付の ID だけ。書き出しに入れる前に、頭のバイトで種類と大きさを確かめる
//   （PNG・JPEG・GIF は、そのまま。WebP・AVIF は、画面が PNG に描き直す。ほかは入れない）。SVG は入れない
//   （SPEC v08 2a 章の X16: 中身のオリジンから戻る SVG は信用しないデータ。HTML として入れない）。
// - ファイルのブロック（TD-2）は、中身を入れず、表示名の1行の段落にする（SPEC_files 3.2。添付の ID と `attachment:` の
//   道は、アプリの外では使えないので書かない）。名前の無いファイルは何も書かない。読むときに変えるので、Markdown・
//   Word・PDF の3つとも同じ。
import {
  type DocNode,
  docModel,
  isAttachmentId,
  isChipDate,
  isPersonId,
  listTabs,
  normalizeFileName,
  tabBody,
} from '@app/editor'
import type * as Y from 'yjs'

export interface ExportTab {
  title: string
  nodes: DocNode[]
}

export interface ExportDoc {
  title: string
  tabs: ExportTab[]
}

/** 書き出しに入れる画像（確かめた後）。 */
export interface ExportImage {
  bytes: Uint8Array
  type: 'png' | 'jpg' | 'gif'
  width: number
  height: number
}

/** 名前と日付の言葉（呼ぶ側が、その文書を今見られる人の分だけ引いておく）。 */
export interface ExportLabels {
  /** チップに出す名前（見られない人・知らない ID は「見られない人」）。`@` は付けない。 */
  person(id: string): string
  /** 日付のチップの言葉（見る人の言葉で）。 */
  date(date: string): string
  /** 入れられなかった画像の代わりの文字。 */
  missingImage(alt: string | null): string
  /** 囲みの種類の名前（TE-4。見る人の言葉で）。無ければ英語の名前。 */
  callout?(kind: string): string
}

const CALLOUT_NAMES: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

/** 囲みの種類（決まりの外は note）と、その名前。 */
export function calloutLabel(n: DocNode, labels: ExportLabels): { kind: string; name: string } {
  const raw = n.attrs?.kind
  const kind = typeof raw === 'string' && raw in CALLOUT_NAMES ? raw : 'note'
  return { kind, name: labels.callout?.(kind) ?? CALLOUT_NAMES[kind]! }
}

/** 画像のキャプション（1行の素の文字。無ければ null）。 */
export function captionOf(n: DocNode): string | null {
  const c = n.attrs?.caption
  return typeof c === 'string' && c.trim() !== '' ? c : null
}

/** 表のセルの中の画像の、紙の上の上限（SPEC_doc_rich_v01 4.4 の 240px）。 */
export const CELL_IMAGE_MAX = 240

/** 書き出す種類。 */
export type ExportFormat = 'markdown' | 'docx' | 'pdf'

/**
 * 部屋の文書を、タブの並びのとおりに読む。`tabTitle` は、名前の無いタブの言葉（画面と同じ「タブ n」）。
 * タブが1つも無い（前からの文書を、部屋がまだ直していない）ことは無いはずだが、そのときは空を返す。
 */
export function readExportDoc(
  doc: Y.Doc,
  title: string,
  tabTitle: (title: string, index: number) => string,
): ExportDoc {
  const tabs = listTabs(doc).map((tab, i) => ({
    title: tabTitle(tab.title, i),
    nodes: fileLines(docModel.blocks(tabBody(doc, tab.id)).map((b) => docModel.toNode(b))),
  }))
  return { title, tabs }
}

/** ファイルのブロックを、表示名の1行の段落にする（名前が無ければ落とす）。入れ子の中も。ほかは、そのまま。 */
export function fileLines(nodes: readonly DocNode[]): DocNode[] {
  return nodes.flatMap((n): DocNode[] => {
    if (n.type === 'file') {
      const name = normalizeFileName(n.attrs?.name)
      return name ? [{ type: 'paragraph', content: [{ type: 'text', text: name }] }] : []
    }
    return [n.content ? { ...n, content: fileLines(n.content) } : n]
  })
}

/** 中身の全部を、文書の順に歩く。 */
export function walk(nodes: readonly DocNode[], visit: (node: DocNode) => void): void {
  for (const n of nodes) {
    visit(n)
    if (n.content) walk(n.content, visit)
  }
}

/** 書き出しに要る、画像の添付の ID とメンションの人の ID（重ならず、出てきた順）。 */
export function collectRefs(doc: ExportDoc): { images: string[]; people: string[] } {
  const images = new Set<string>()
  const people = new Set<string>()
  for (const tab of doc.tabs) {
    walk(tab.nodes, (n) => {
      if (n.type === 'image' && isAttachmentId(n.attrs?.attachment))
        images.add(String(n.attrs?.attachment).toLowerCase())
      else if (n.type === 'mention' && isPersonId(n.attrs?.person)) people.add(String(n.attrs?.person))
    })
  }
  return { images: [...images], people: [...people] }
}

/** 文字のチップの言葉（`@名前` か、日付の言葉）。形の合わないチップは空。 */
export function chipText(node: DocNode, labels: ExportLabels): string {
  if (node.type === 'mention') {
    const id = node.attrs?.person
    return isPersonId(id) ? `@${labels.person(id)}` : ''
  }
  const d = node.attrs?.date
  return isChipDate(d) ? labels.date(d) : ''
}

// ---- 画像のバイト ---------------------------------------------------------------------------------------------

export type SniffedType = 'png' | 'jpg' | 'gif' | 'webp' | 'avif'

/** 1枚の画像の上限（添付の上限と同じ 10 MiB）と、縦横の上限（Word と印刷で扱える大きさ）。 */
export const EXPORT_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const EXPORT_IMAGE_MAX_SIDE = 20_000
/** 1つの書き出しに入れる画像の合計の上限（ブラウザーの手元の記憶を使い切らないように）。 */
export const EXPORT_IMAGES_MAX_TOTAL = 200 * 1024 * 1024

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8)
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!

/** 頭のバイトで、画像の種類と縦横を読む。読めなければ null（入れない）。WebP・AVIF は種類だけ（縦横は描き直して知る）。 */
export function sniffImage(bytes: Uint8Array): { type: SniffedType; width: number; height: number } | null {
  if (bytes.length < 12) return null
  const ok = (type: SniffedType, width: number, height: number) =>
    width > 0 && height > 0 && width <= EXPORT_IMAGE_MAX_SIDE && height <= EXPORT_IMAGE_MAX_SIDE
      ? { type, width, height }
      : null
  // PNG: 89 50 4E 47 0D 0A 1A 0A、IHDR の幅と高さ。
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes.length >= 24) {
    if (String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return null
    return ok('png', u32be(bytes, 16), u32be(bytes, 20))
  }
  // GIF: GIF87a / GIF89a、論理画面の幅と高さ（小さい順）。
  const head6 = String.fromCharCode(...bytes.subarray(0, 6))
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return ok('gif', u16le(bytes, 6), u16le(bytes, 8))
  // JPEG: FF D8、SOF の印（C0〜CF のうち C4・C8・CC を除く）の高さと幅。
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null
      const marker = bytes[i + 1]!
      if (marker === 0xff) {
        i += 1
        continue
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      const len = u16be(bytes, i + 2)
      if (len < 2) return null
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return ok('jpg', u16be(bytes, i + 7), u16be(bytes, i + 5))
      }
      i += 2 + len
    }
    return null
  }
  // WebP: RIFF....WEBP。AVIF: ....ftypavif / avis。
  if (head6.startsWith('RIFF') && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP')
    return { type: 'webp', width: 0, height: 0 }
  const brand = String.fromCharCode(...bytes.subarray(4, 12))
  if (brand === 'ftypavif' || brand === 'ftypavis') return { type: 'avif', width: 0, height: 0 }
  return null
}

/** 紙の上の大きさ（96 dpi の画素。幅は本文の幅、縦は1ページに収まる大きさまで縮める。大きくはしない）。 */
export function fitOnPage(
  width: number,
  height: number,
  maxWidth = 600,
  maxHeight = 820,
): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// ---- ファイルの名前 ----------------------------------------------------------------------------------------------

/**
 * 題から、ファイルの名前を作る: OS が使えない字（`/ \ : * ? " < > |`）、制御文字、向きを変える字・見えない字を除き、
 * 続く空白を1つにし、前後の空白と点を除き、80 文字で切る。空になれば `fallback`。
 */
export function fileBaseName(title: string, fallback: string): string {
  const clean = title
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を除くための式
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/(?:(?!‍)\p{Cf})/gu, '')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const cut = Array.from(clean).slice(0, 80).join('').trim()
  return cut || fallback
}
