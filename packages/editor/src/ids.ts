// ブロックの ID と、Markdown の中の ID の印。
//   - ID は 10文字。紛らわしい字（l、o、0、1）を使わない 32文字から選ぶ。約50ビット。
//   - サーバーも画面のエディターも、同じ関数で作る。
//   - 読み出す Markdown は、いちばん上の階のブロックの前の行に `<!-- b:ID -->` を置く。HTML のコメントなので、
//     どの Markdown の読み手でも本文にならず、表やコードの前にも置ける。
// 試作B（doc-agent-edit/src/core/ids.ts）から移した。

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789' // 32 letters

export function newBlockId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  let out = ''
  for (const b of bytes) out += ALPHABET[b & 31]
  return out
}

/** 文書の中で受け付ける ID の形（別の作り方の ID でも、この形なら通す）。 */
export const BLOCK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function isBlockId(v: unknown): v is string {
  return typeof v === 'string' && BLOCK_ID_RE.test(v)
}

export const marker = (id: string): string => `<!-- b:${id} -->`

const MARKER_LINE = /^[ \t]*<!--\s*b:([A-Za-z0-9_-]{1,64})\s*-->[ \t]*(?:\r?\n|$)/gm
const MARKER_ONLY = /^[ \t]*<!--\s*b:([A-Za-z0-9_-]{1,64})\s*-->[ \t]*$/

/**
 * エージェントが送る Markdown から、ID の印の行を取り除く。ID はサーバーだけが決めるので、入力の印で ID は決まらない。
 * 囲んだコード（```）の中の印は本文なので残す。
 */
export function stripMarkers(markdown: string): string {
  return mapOutsideFences(markdown, (chunk) => chunk.replace(MARKER_LINE, ''))
}

export interface MarkedPart {
  /** この部分の前の印の ID。最初の印より前の文字なら null。 */
  id: string | null
  markdown: string
}

/**
 * ID つきの Markdown（`toMarkedMarkdown` が書くもの）を、印ごとの部分に分ける。囲んだコードの外の印の行だけを数える。
 * 各部分の前後の空行は落とす。
 */
export function splitMarked(markdown: string): MarkedPart[] {
  const parts: MarkedPart[] = []
  let current: MarkedPart = { id: null, markdown: '' }
  let fence: string | null = null
  for (const line of markdown.split(/\r?\n/)) {
    const f = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence === null && f) fence = f[1]!
    else if (fence !== null && f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && line.trim() === f[1])
      fence = null
    const m = fence === null ? MARKER_ONLY.exec(line) : null
    if (m) {
      parts.push(current)
      current = { id: m[1]!, markdown: '' }
      continue
    }
    current.markdown += `${line}\n`
  }
  parts.push(current)
  return parts
    .map((p) => ({ id: p.id, markdown: p.markdown.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '') }))
    .filter((p) => p.id !== null || p.markdown !== '')
}

/** 囲んだコード（``` か ~~~）の外の部分にだけ fn を当てる。 */
function mapOutsideFences(markdown: string, fn: (chunk: string) => string): string {
  const lines = markdown.split(/(?<=\n)/)
  let out = ''
  let chunk = ''
  let fence: string | null = null
  for (const line of lines) {
    const f = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence === null) {
      if (f) {
        out += fn(chunk) + line
        chunk = ''
        fence = f[1]!
      } else chunk += line
    } else {
      out += line
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && line.trim() === f[1]) fence = null
    }
  }
  return out + fn(chunk)
}

/** 短いハッシュ（cyrb53）。ブロックの中身が変わったかを比べるためだけに使う。 */
export function hash53(str: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}
