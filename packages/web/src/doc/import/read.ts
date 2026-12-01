// 取り込み（T2b-11）: ファイルを読んで、文書の中身（決まりの JSON）と、上げる画像にする。通信はしない。
//
// - Markdown（.md）: 文書の Markdown の読み方（@app/editor の readMarkdown。エージェントの Markdown と同じ）。
//   画像は、`data:image/…;base64,…` と、束（.zip）の中のファイルだけを画像にする。外の URL は取りに行かない（リンク）。
// - 書き出しの束（.zip。T2b-10 の Markdown の書き出し）: 中の Markdown 1つと、その道の画像。
// - Word（.docx）: zip を上限つきで開き（zip.ts）、縮めずに詰め直したものを `mammoth` で HTML にする。HTML は、
//   **動かない文書**（DOMParser）として読み、本体の画面の文書には入れない（SPEC v08 2a 章 X14）。知らない部品を
//   落としてから、貼り付けと同じ読み方と検査（@app/editor/import の readHtml）を通す。
// - どれも、最後に clean.ts（危ないリンク、メンション、画像、決まり）を通す。
import { type DocNode, isSafeUrl, READ_NOTES, readMarkdown, type ReadNote } from '@app/editor'
import { readHtml } from '@app/editor/import'
import { zipSync } from 'fflate'
import mammoth from 'mammoth'
import { finishNodes, sniffImage, takeTitle } from './clean'
import {
  IMPORT_IMAGE_MAX_BYTES,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_HTML_CHARS,
  IMPORT_MAX_UNZIPPED_BYTES,
  IMPORT_MAX_ZIP_ENTRIES,
  ImportError,
  Tally,
} from './model'
import { looksLikeZip, readZip, ZipError } from './zip'

export type ImportFormat = 'markdown' | 'bundle' | 'docx'

export interface ReadImport {
  format: ImportFormat
  title: string
  /** いちばん上の階のブロック。画像は、仮の ID（`images` の鍵）を指す。 */
  nodes: DocNode[]
  /** 仮の ID → 画像の中身（`nodes` が指すものだけ。出てくる順）。 */
  images: Map<string, Uint8Array>
  tally: Tally
}

/** 名前と中身の頭から、形を決める。合わなければ unsupported。 */
export function detectFormat(name: string, bytes: Uint8Array): ImportFormat {
  const ext = /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() ?? ''
  if (ext === 'docx') {
    if (!looksLikeZip(bytes)) throw new ImportError('broken')
    return 'docx'
  }
  if (ext === 'zip') {
    if (!looksLikeZip(bytes)) throw new ImportError('broken')
    return 'bundle'
  }
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  throw new ImportError('unsupported')
}

/** 名前から題（拡張子を除く）。 */
export function titleFromName(name: string): string {
  return name.replace(/\.[a-z0-9]{1,10}$/i, '')
}

/** UTF-8 の文字として読む（読めない・NUL を含むものは壊れたファイル）。頭の BOM は取る。 */
export function decodeText(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ImportError('broken')
  }
  if (text.includes('\u0000')) throw new ImportError('broken')
  return text.replace(/^﻿/, '')
}

const zipLimits = { maxBytes: IMPORT_MAX_UNZIPPED_BYTES, maxEntries: IMPORT_MAX_ZIP_ENTRIES }

function openZip(bytes: Uint8Array): Map<string, Uint8Array> {
  try {
    return readZip(bytes, zipLimits)
  } catch (err) {
    if (err instanceof ZipError) {
      throw new ImportError(
        err.problem === 'tooBig' ? 'tooBigUnzipped' : err.problem === 'tooManyFiles' ? 'tooManyFiles' : 'broken',
      )
    }
    throw new ImportError('broken')
  }
}

/** ファイルを読む（どの形でも、ここが入口）。 */
export async function readImportFile(name: string, bytes: Uint8Array): Promise<ReadImport> {
  if (bytes.length > IMPORT_MAX_BYTES) throw new ImportError('tooLarge')
  const format = detectFormat(name, bytes)
  const fallback = titleFromName(name)
  if (format === 'markdown') return { format, ...readMarkdownText(decodeText(bytes), fallback, () => null) }
  if (format === 'bundle') return { format, ...readBundle(openZip(bytes), fallback) }
  return { format, ...(await readDocx(openZip(bytes), fallback)) }
}

// ---- Markdown -------------------------------------------------------------------------------------------------

const DATA_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp|avif);base64,([A-Za-z0-9+/=\s]+)$/i

function decodeBase64(text: string): Uint8Array | null {
  try {
    const bin = atob(text.replace(/\s+/g, ''))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

/** 形を変えたものの知らせのうち、一覧で「形を変えた」に入れるもの（画像の分は、画像の行で数える）。 */
const CONVERTED_NOTES: readonly ReadNote[] = READ_NOTES.filter((n) => n !== 'outside_image_as_link')

/**
 * Markdown の文字を読む。`file(href)` は、束の中の画像の中身（無ければ null）。
 * 画像の URL ごとに、仮の ID を1つ決める（同じ URL は同じ ID）。
 */
export function readMarkdownText(
  text: string,
  fallbackTitle: string,
  file: (href: string) => Uint8Array | null,
): Omit<ReadImport, 'format'> {
  const tally = new Tally()
  const byHref = new Map<string, string | null>()
  const images = new Map<string, Uint8Array>()
  /** 画像として読めなかった URL（ファイルの中に無い・使えない形式）。clean.ts が、そのリンクを数える。 */
  const missing = new Set<string>()
  const unsupported = new Set<string>()
  const imageAttachment = (href: string): string | null => {
    if (byHref.has(href)) return byHref.get(href) ?? null
    let bytes: Uint8Array | null = null
    const data = DATA_IMAGE.exec(href)
    if (data) bytes = decodeBase64(data[2]!)
    else if (/^data:/i.test(href)) unsupported.add(href)
    else if (!/^https?:/i.test(href)) {
      bytes = file(href)
      if (!bytes) missing.add(href)
    }
    const id = bytes ? crypto.randomUUID() : null
    if (id && bytes) images.set(id, bytes)
    byHref.set(href, id)
    return id
  }
  const read = readMarkdown(text, { imageAttachment })
  // 読めなかった（深すぎる入れ子でスタックが尽きた、など）。中身が全部消えるので、空の文書を作らずに断る（レビュー1回目）。
  if (read.nodes.length === 0 && read.problems.length > 0) throw new ImportError('broken')
  for (const loss of read.losses) if (CONVERTED_NOTES.includes(loss.kind)) tally.add('converted', loss.count)
  const outside = read.losses.find((l) => l.kind === 'outside_image_as_link')?.count ?? 0
  const titled = takeTitle(read.nodes, fallbackTitle)
  const done = finishNodes(titled.nodes, images, tally, { missing, unsupported })
  // 外の URL の画像（リンクにした）= 画像をリンクにした数 − そのうち、ファイルに無い・使えない形式だった数。
  tally.add('imageExternal', outside - done.imageLinks)
  return { title: titled.title, nodes: done.nodes, images: done.images, tally }
}

/** 書き出しの束: Markdown が1つだけ。画像は、その Markdown からの道。 */
function readBundle(files: Map<string, Uint8Array>, fallbackTitle: string): Omit<ReadImport, 'format'> {
  const mds = [...files.keys()].filter((n) => /\.(md|markdown)$/i.test(n) && !n.split('/').includes('__MACOSX'))
  if (mds.length !== 1) throw new ImportError('noMarkdownInZip')
  const mdName = mds[0]!
  const dir = mdName.includes('/') ? mdName.slice(0, mdName.lastIndexOf('/') + 1) : ''
  const text = decodeText(files.get(mdName)!)
  const file = (href: string) => {
    const path = resolvePath(dir, href)
    return path === null ? null : (files.get(path) ?? null)
  }
  return readMarkdownText(text, titleFromName(mdName.slice(dir.length)) || fallbackTitle, file)
}

/** 束の中の道を決める（`./`・`..`・`%xx` を読む）。束の外を指すもの・スキームつきは null。 */
export function resolvePath(dir: string, href: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('/') || href.startsWith('#')) return null
  let raw: string
  try {
    raw = decodeURIComponent(href.split(/[?#]/)[0]!)
  } catch {
    return null
  }
  const parts: string[] = dir.split('/').filter(Boolean)
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.join('/')
}

// ---- Word -----------------------------------------------------------------------------------------------------

/**
 * 動かない文書（本体の文書に入れない）で、取り込まない部品。中身ごと落とす。mammoth の HTML には、ふつう出てこない
 * （重ねの守り）。
 */
const UNKNOWN_TAGS = [
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'canvas',
  'video',
  'audio',
  'source',
  'track',
  'picture',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'link',
  'meta',
  'base',
]

/** 動かない文書の HTML から、知らない部品と、危ないリンクを落とし、数える（画像は `data-attachment` のものだけ残す）。 */
export function scrubHtml(body: HTMLElement, tally: Tally): void {
  for (const el of [...body.querySelectorAll(UNKNOWN_TAGS.join(','))]) {
    // 先に親ごと消えたものは数えない。
    if (!el.isConnected) continue
    tally.add('unknownPart')
    el.remove()
  }
  for (const a of [...body.querySelectorAll('a[href]')]) {
    if (!isSafeUrl(a.getAttribute('href'))) {
      tally.add('unsafeLink')
      a.removeAttribute('href')
    }
  }
  for (const img of [...body.querySelectorAll('img')]) {
    if (img.hasAttribute('data-import-skip')) img.remove()
    else if (!img.getAttribute('data-attachment')) {
      tally.add('imageMissing')
      img.remove()
    }
  }
}

/** 動かない文書を作る（スクリプトは動かず、画像は読み込まれない）。 */
export function inertBody(html: string): HTMLElement {
  return new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html').body
}

interface MammothImage {
  contentType?: string
  /** 中身（zip の中のファイル。`read()` は Node の Buffer を使うので、ブラウザーでは使えない）。 */
  readAsArrayBuffer(): Promise<ArrayBuffer | Uint8Array>
}

async function readDocx(files: Map<string, Uint8Array>, fallbackTitle: string): Promise<Omit<ReadImport, 'format'>> {
  if (!files.has('[Content_Types].xml')) throw new ImportError('broken')
  const tally = new Tally()
  const images = new Map<string, Uint8Array>()
  // 縮めずに詰め直す（上限を見て開いた中身だけを、Word を読む部品に渡す。部品は、同じ zip を自分では開き直さない）。
  const packed = zipSync(
    Object.fromEntries([...files].map(([k, v]) => [k, [v, { level: 0 }] as const])) as Parameters<typeof zipSync>[0],
  )
  const onImage = async (image: MammothImage) => {
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await image.readAsArrayBuffer())
    } catch {
      // 外のファイルへのリンクの画像など（読まない）。
      tally.add('imageMissing')
      return { 'data-import-skip': '1' }
    }
    if (bytes.length > IMPORT_IMAGE_MAX_BYTES) {
      tally.add('imageTooLarge')
      return { 'data-import-skip': '1' }
    }
    if (!sniffImage(bytes)) {
      tally.add('imageUnsupported')
      return { 'data-import-skip': '1' }
    }
    const id = crypto.randomUUID()
    images.set(id, bytes)
    return { 'data-attachment': id }
  }
  const convertImage = mammoth.images.imgElement(onImage as never)
  let html: string
  let messages: { type: string }[]
  try {
    const result = await mammoth.convertToHtml(
      // 画面の束では arrayBuffer を、テスト（Bun）では buffer を読む。どちらも同じ中身。外のファイルは読ませない。
      { arrayBuffer: packed.buffer, buffer: packed } as never,
      {
        convertImage,
        externalFileAccess: false,
        // Word の「表題」は、文書の題にする（下の takeTitle）。
        styleMap: ["p[style-name='Title'] => h1:fresh"],
      } as never,
    )
    html = result.value
    messages = result.messages
  } catch {
    throw new ImportError('broken')
  }
  tally.add('wordPart', messages.length)
  // 本文が上限（20 万字）を大きく越える Word は、HTML の大きさで先に断る（HTML を読む・決まりに直す前に。画面を長く
  // 止めないため。レビュー1回目）。HTML は書式の札を含むので、上限の 50 倍まで待つ。
  if (html.length > IMPORT_MAX_HTML_CHARS) throw new ImportError('tooLong')
  const body = inertBody(html)
  scrubHtml(body, tally)
  const read = readHtml(body)
  tally.add('block', read.droppedBlocks)
  // Word を読む部品は、もとの空の段落を落とす。残る空の段落は、文の中の画像を段落から出したときに分かれた所だけ。
  const nodes = read.nodes.filter((n) => !(n.type === 'paragraph' && !n.content?.length))
  const titled = takeTitle(nodes, fallbackTitle)
  const done = finishNodes(titled.nodes, images, tally, {})
  return { title: titled.title, nodes: done.nodes, images: done.images, tally }
}
