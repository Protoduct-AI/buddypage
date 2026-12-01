// 取り込みの zip（T2b-11。Word の .docx と、書き出しの Markdown の束 .zip）を、上限を見ながら開く。
//
// SPEC v08 2a 章 X14: 5 MiB の上限は、縮めた大きさにしか効かない。**展開した大きさ（合計 50 MiB）と、中のファイルの
// 数（2,000）にも上限**を掛け、越えたら**展開の途中で止める**（zip 爆弾）。
// - 中のファイルの一覧（中央の目録）を自分で読む。数は、目録を読み始める前（終わりの記録の数）と、読みながらの両方で見る。
// - 申告の大きさは信じない。縮めた中身を小さく切って（4 KiB ずつ）fflate の流れの展開に渡し、出てきた大きさを足して
//   いく。上限を越えた時点で止める（1回に出てくるのは、4 KiB の約 1,032 倍まで）。
// - 使える形だけ: 縮めない（0）か deflate（8）。暗号、ZIP64、分けた zip、名前の重なりは「壊れたファイル」として断る。
// - 全部メモリーの中（ディスクに書かない）。
import { Inflate } from 'fflate'

export class ZipError extends Error {
  constructor(readonly problem: 'broken' | 'tooBig' | 'tooManyFiles') {
    super(problem)
    this.name = 'ZipError'
  }
}

export interface ZipLimits {
  /** 展開した大きさの合計の上限（バイト）。 */
  maxBytes: number
  /** 中のファイルの数の上限。 */
  maxEntries: number
}

const SLICE = 4 * 1024

const u16 = (b: Uint8Array, at: number) => {
  if (at + 2 > b.length) throw new ZipError('broken')
  return b[at]! | (b[at + 1]! << 8)
}
const u32 = (b: Uint8Array, at: number) => {
  if (at + 4 > b.length) throw new ZipError('broken')
  return (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0
}

/** zip の頭（ローカルの見出し）で始まるか。 */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

/** 終わりの記録（End of central directory）の位置。無ければ壊れている。 */
function findEnd(b: Uint8Array): number {
  const min = Math.max(0, b.length - 22 - 0xffff)
  for (let i = b.length - 22; i >= min; i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) return i
  }
  throw new ZipError('broken')
}

const utf8 = new TextDecoder('utf-8', { fatal: false })
const latin1 = new TextDecoder('latin1')

/** zip を開き、中のファイル（名前 → 中身）を返す。上限を越えたら途中で止めて ZipError。 */
export function readZip(b: Uint8Array, limits: ZipLimits): Map<string, Uint8Array> {
  const end = findEnd(b)
  const disk = u16(b, end + 4)
  const cdDisk = u16(b, end + 6)
  const onDisk = u16(b, end + 8)
  const total = u16(b, end + 10)
  const cdSize = u32(b, end + 12)
  const cdOffset = u32(b, end + 16)
  // 分けた zip・ZIP64（目印の 0xFFFF / 0xFFFFFFFF）は使わない。
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) throw new ZipError('broken')
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('broken')
  if (total > limits.maxEntries) throw new ZipError('tooManyFiles')
  if (cdOffset + cdSize > end) throw new ZipError('broken')

  const out = new Map<string, Uint8Array>()
  let used = 0
  let at = cdOffset
  let count = 0
  while (at < cdOffset + cdSize) {
    if (u32(b, at) !== 0x02014b50) throw new ZipError('broken')
    count++
    if (count > limits.maxEntries) throw new ZipError('tooManyFiles')
    const flags = u16(b, at + 8)
    const method = u16(b, at + 10)
    const compSize = u32(b, at + 20)
    const nameLen = u16(b, at + 28)
    const extraLen = u16(b, at + 30)
    const commentLen = u16(b, at + 32)
    const localAt = u32(b, at + 42)
    if (at + 46 + nameLen > b.length) throw new ZipError('broken')
    const rawName = b.subarray(at + 46, at + 46 + nameLen)
    const name = (flags & 0x800 ? utf8 : latin1).decode(rawName)
    at += 46 + nameLen + extraLen + commentLen
    // 暗号つき（bit 0）は読まない。
    if (flags & 1) throw new ZipError('broken')
    if (method !== 0 && method !== 8) throw new ZipError('broken')
    if (compSize === 0xffffffff || localAt === 0xffffffff) throw new ZipError('broken')
    if (out.has(name)) throw new ZipError('broken')
    // ローカルの見出しから、中身の始まりを決める（名前と追加の長さは、目録と違ってよい）。
    if (u32(b, localAt) !== 0x04034b50) throw new ZipError('broken')
    const start = localAt + 30 + u16(b, localAt + 26) + u16(b, localAt + 28)
    if (start + compSize > b.length) throw new ZipError('broken')
    const data = b.subarray(start, start + compSize)
    const budget = limits.maxBytes - used
    const body = method === 0 ? stored(data, budget) : inflate(data, budget)
    used += body.length
    // フォルダの見出し（名前が / で終わる、中身なし）は数えるが、残さない。
    if (!name.endsWith('/')) out.set(name, body)
  }
  if (count !== total) throw new ZipError('broken')
  return out
}

function stored(data: Uint8Array, budget: number): Uint8Array {
  if (data.length > budget) throw new ZipError('tooBig')
  return data.slice()
}

/** deflate を、出てきた大きさを数えながら展開する。上限を越えたら、その時点で止める。 */
function inflate(data: Uint8Array, budget: number): Uint8Array {
  const chunks: Uint8Array[] = []
  let size = 0
  let done = false
  const inf = new Inflate((chunk, final) => {
    size += chunk.length
    if (size > budget) throw new ZipError('tooBig')
    chunks.push(chunk)
    if (final) done = true
  })
  try {
    for (let i = 0; i < data.length; i += SLICE) {
      const end = Math.min(data.length, i + SLICE)
      inf.push(data.subarray(i, end), end === data.length)
    }
    if (data.length === 0) inf.push(new Uint8Array(0), true)
  } catch (err) {
    if (err instanceof ZipError) throw err
    throw new ZipError('broken')
  }
  if (!done) throw new ZipError('broken')
  const out = new Uint8Array(size)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}
