// 取り込み（T2b-11）の最後の検査。どの形から読んだ中身も、文書に入れる前に、ここを通す。
//
// - 危ないリンク（isSafeUrl に合わない）: リンクを外し、文字は残す（貼り付けと同じ）。
// - メンション: 人の ID は取り込まない（ほかの組織の人の ID かもしれない。新しい文書は作った人しか見られない）。「@」の文字に。
// - 画像: 取り込みで読んだ画像（仮の ID）だけを残す。ほかの添付の ID（別の文書の Markdown など）は落とす。
//   上げる数の上限（IMPORT_MAX_IMAGES）を越えた分も落とす。
// - 最後に、決まり（canonical・validateNodes）に合わない、いちばん上の階のブロックを落とす。
import { canonical, type DocMark, type DocNode, isSafeUrl, textOf, validateNodes } from '@app/editor'
import { IMPORT_MAX_IMAGES, IMPORT_TITLE_MAX, type Tally } from './model'

/**
 * 画像を落とした後の入れ物の直し（TE-4）: 表のセルが空になったら空の段落1つ（セルは空にできない）。画像の横並びは、
 * 空なら消し（null）、1枚ならふつうの画像にする。ほかは、そのまま。
 */
export function refill(n: DocNode, content: DocNode[]): DocNode | null {
  if ((n.type === 'tableCell' || n.type === 'tableHeader') && content.length === 0)
    return { ...n, content: [{ type: 'paragraph' }] }
  if (n.type === 'gallery') {
    if (content.length === 0) return null
    if (content.length === 1) return content[0]!
  }
  return { ...n, content }
}

export interface FinishOptions {
  /** 画像として読めなかった URL（ファイルの中に無い）。そのリンクは「画像（無い）」と数える。 */
  missing?: ReadonlySet<string>
  /** 画像として読めなかった URL（使えない形式）。 */
  unsupported?: ReadonlySet<string>
}

export interface Finished {
  nodes: DocNode[]
  /** 残った画像（仮の ID → 中身。出てくる順）。 */
  images: Map<string, Uint8Array>
  /** missing・unsupported のリンクとして数えた数。 */
  imageLinks: number
}

const linkOf = (marks: readonly DocMark[] | undefined) => marks?.find((m) => m.type === 'link')

export function finishNodes(
  nodes: readonly DocNode[],
  read: ReadonlyMap<string, Uint8Array>,
  tally: Tally,
  options: FinishOptions,
): Finished {
  const kept = new Map<string, Uint8Array>()
  let imageLinks = 0

  const inline = (list: readonly DocNode[]): DocNode[] => {
    const out: DocNode[] = []
    let lastHref: string | null = null
    for (const n of list) {
      if (n.type === 'mention') {
        tally.add('mention')
        out.push({ type: 'text', text: '@', ...(n.marks ? { marks: n.marks } : {}) })
        lastHref = null
        continue
      }
      const link = linkOf(n.marks)
      const href = link ? String(link.attrs?.href ?? '') : null
      if (link && !isSafeUrl(href)) {
        // 同じリンクが、書式の違いで続けて分かれていても、1つと数える。
        if (href !== lastHref) {
          if (options.missing?.has(href ?? '')) {
            tally.add('imageMissing')
            imageLinks++
          } else if (options.unsupported?.has(href ?? '')) {
            tally.add('imageUnsupported')
            imageLinks++
          } else tally.add('unsafeLink')
        }
        const marks = (n.marks ?? []).filter((m) => m !== link)
        const { marks: _drop, ...rest } = n
        out.push(marks.length ? { ...rest, marks } : rest)
        lastHref = href
        continue
      }
      lastHref = null
      out.push(n.content ? { ...n, content: inline(n.content) } : n)
    }
    return out
  }

  const block = (n: DocNode): DocNode | null => {
    if (n.type === 'image') {
      const id = String(n.attrs?.attachment ?? '')
      const bytes = read.get(id)
      if (!bytes) {
        tally.add('imageMissing')
        return null
      }
      if (!kept.has(id) && kept.size >= IMPORT_MAX_IMAGES) {
        tally.add('imageTooMany')
        return null
      }
      kept.set(id, bytes)
      return n
    }
    if (!n.content) return n
    // 文字を持つ節（段落・見出し・コード）は、中の文字と書式を見る。ほかは、子のブロックを見る。
    const hasInline = n.content.some(
      (c) => c.type === 'text' || c.type === 'hardBreak' || c.type === 'mention' || c.type === 'date',
    )
    const content = hasInline ? inline(n.content) : n.content.flatMap((c) => block(c) ?? [])
    return refill(n, content)
  }

  const out: DocNode[] = []
  for (const n of nodes) {
    const done = block(n)
    if (!done) continue
    let one: DocNode
    try {
      one = canonical([done])[0] as DocNode
    } catch {
      tally.add('block')
      continue
    }
    if (validateNodes([one]).length > 0) tally.add('block')
    else out.push(one)
  }
  // 落としたブロックの中にあった画像は、上げない。
  const used = new Set<string>()
  const walk = (list: readonly DocNode[]) => {
    for (const n of list) {
      if (n.type === 'image') used.add(String(n.attrs?.attachment ?? ''))
      if (n.content) walk(n.content)
    }
  }
  walk(out)
  const images = new Map([...kept].filter(([id]) => used.has(id)))
  return { nodes: out, images, imageLinks }
}

/** 題: 頭のブロックが大きい見出し（#）なら、その文字を題にして、本文から外す。無ければ、ファイルの名前。 */
export function takeTitle(nodes: readonly DocNode[], fallback: string): { title: string; nodes: DocNode[] } {
  const first = nodes[0]
  if (first?.type === 'heading' && Number(first.attrs?.level) === 1) {
    const text = cleanTitle(textOf(first))
    if (text) return { title: text, nodes: nodes.slice(1) }
  }
  return { title: cleanTitle(fallback), nodes: [...nodes] }
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: 題に入れられない制御文字を空白にするため
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g

/** 題の決まり（サーバーの parseTitle）に合わせる: 改行・制御文字を空白に、前後を削り、200 字まで。 */
export function cleanTitle(text: string): string {
  const one = text.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  return [...one].slice(0, IMPORT_TITLE_MAX).join('').trim()
}

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif'

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v)
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to))

/** 画像の種類を中身の頭で決める（サーバーの sniffImage と同じ形。packages/api/src/lib/attachments.ts）。 */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'image/gif'
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(bytes, 8, 12))) return 'image/avif'
  return null
}
