// PDF の書き出し（T2b-10）: ブラウザーの印刷を使う（「PDF に保存」を選ぶ）。印刷用の見た目（print.css）。
//
// - 印刷用の中身を、ページの最後に1つの要素として作る（画面には出さない）。印刷の間だけ、ほかの全部を隠す。
// - 中身は DOM の部品で組み立て、文字は textContent で入れる（文書の文字を HTML として読まない）。
// - 画像は、書き出しの前に確かめたバイトを `data:` の画像にする（SPEC v08 2a 章の X16 と同じ扱い。改めて読み込みに行かない）。
// - リンクは、許す URL（http・https・mailto）だけ。紙では押せないので、印刷の見た目で URL を後ろに添える。
// - 題は、印刷の間だけページの題にする（ブラウザーが、PDF のファイルの名前に使う）。
import type { DocMark, DocNode } from '@app/editor'
import { galleryColumns, isSafeUrl } from '@app/editor'
import {
  CELL_IMAGE_MAX,
  type ExportDoc,
  type ExportImage,
  type ExportLabels,
  calloutLabel,
  captionOf,
  chipText,
  fitOnPage,
} from './model'
import './print.css'

export const PRINT_ROOT_ATTR = 'data-export-print'
const PRINTING_CLASS = 'export-printing'

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const MIME: Record<ExportImage['type'], string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif' }

const hasMark = (marks: DocMark[] | undefined, type: string) => marks?.some((m) => m.type === type) ?? false

function textRun(n: DocNode): Node {
  let node: Node = document.createTextNode(n.text ?? '')
  const wrap = (tag: 'strong' | 'em' | 's' | 'code') => {
    const w = el(tag)
    w.append(node)
    node = w
  }
  if (hasMark(n.marks, 'code')) wrap('code')
  if (hasMark(n.marks, 'strike')) wrap('s')
  if (hasMark(n.marks, 'italic')) wrap('em')
  if (hasMark(n.marks, 'bold')) wrap('strong')
  const href = n.marks?.find((m) => m.type === 'link')?.attrs?.href
  if (typeof href === 'string' && isSafeUrl(href) && !href.trim().startsWith('#')) {
    const a = el('a')
    a.href = href.trim()
    a.rel = 'noopener noreferrer'
    a.append(node)
    node = a
  }
  return node
}

function inlines(parent: HTMLElement, nodes: readonly DocNode[] | undefined, labels: ExportLabels) {
  for (const n of nodes ?? []) {
    if (n.type === 'text') parent.append(textRun(n))
    else if (n.type === 'hardBreak') parent.append(el('br'))
    else if (n.type === 'mention' || n.type === 'date') {
      const text = chipText(n, labels)
      if (text) parent.append(el('span', 'ep-chip', text))
    }
  }
}

function blocks(
  parent: HTMLElement,
  nodes: readonly DocNode[],
  labels: ExportLabels,
  images: ReadonlyMap<string, ExportImage>,
  box: { width: number; height: number } = { width: 600, height: 820 },
) {
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph': {
        const p = el('p')
        inlines(p, n.content, labels)
        parent.append(p)
        break
      }
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(n.attrs?.level) || 1))
        // 題を h1 にするので、本文の見出しは1段下げて描く（見た目の大きさは print.css が決める）。
        const h = el(`h${Math.min(6, level + 1)}` as 'h2', `ep-h${level}`)
        inlines(h, n.content, labels)
        parent.append(h)
        break
      }
      case 'bulletList':
      case 'taskList': {
        const ul = el('ul', n.type === 'taskList' ? 'ep-tasks' : undefined)
        for (const item of n.content ?? []) {
          const li = el('li')
          if (n.type === 'taskList') {
            const done = item.attrs?.checked === true
            li.className = done ? 'ep-done' : ''
            li.append(el('span', 'ep-box', done ? '☑' : '☐'))
          }
          blocks(li, item.content ?? [], labels, images)
          ul.append(li)
        }
        parent.append(ul)
        break
      }
      case 'orderedList': {
        const ol = el('ol')
        const start = Number(n.attrs?.start)
        if (Number.isInteger(start) && start !== 1) ol.start = start
        const type = n.attrs?.type
        if (typeof type === 'string' && /^[1aAiI]$/.test(type)) ol.type = type
        for (const item of n.content ?? []) {
          const li = el('li')
          blocks(li, item.content ?? [], labels, images)
          ol.append(li)
        }
        parent.append(ol)
        break
      }
      case 'blockquote': {
        const q = el('blockquote')
        blocks(q, n.content ?? [], labels, images)
        parent.append(q)
        break
      }
      case 'callout': {
        // 囲み（TE-4）: 地の色が出ない印刷でも分かるように、線と、種類の名前を必ず出す。
        const { kind, name } = calloutLabel(n, labels)
        const wrap = el('div', `ep-callout ep-callout-${kind}`)
        wrap.append(el('p', 'ep-callout-name', name))
        blocks(wrap, n.content ?? [], labels, images)
        parent.append(wrap)
        break
      }
      case 'gallery': {
        // 画像の横並び（TE-4）: 空は描かず、1枚はふつうの画像。列の数で、紙の幅を分ける。
        const kids = (n.content ?? []).filter((c) => c.type === 'image')
        if (kids.length === 0) break
        if (kids.length === 1) {
          blocks(parent, kids, labels, images, box)
          break
        }
        const cols = galleryColumns(n.attrs?.columns, kids.length)
        const grid = el('div', 'ep-gallery')
        grid.dataset.cols = String(cols)
        const cell = { width: Math.floor((box.width - (cols - 1) * 12) / cols), height: box.height }
        blocks(grid, kids, labels, images, cell)
        parent.append(grid)
        break
      }
      case 'codeBlock': {
        const pre = el('pre')
        pre.append(el('code', undefined, (n.content ?? []).map((c) => c.text ?? '').join('')))
        parent.append(pre)
        break
      }
      case 'horizontalRule':
        parent.append(el('hr'))
        break
      case 'table': {
        const table = el('table')
        const body = el('tbody')
        for (const row of n.content ?? []) {
          const tr = el('tr')
          for (const cell of row.content ?? []) {
            const td = el(cell.type === 'tableHeader' ? 'th' : 'td')
            const colspan = Number(cell.attrs?.colspan)
            const rowspan = Number(cell.attrs?.rowspan)
            if (colspan > 1) td.colSpan = colspan
            if (rowspan > 1) td.rowSpan = rowspan
            const align = cell.attrs?.align
            if (align === 'center' || align === 'right') td.style.textAlign = align
            blocks(td, cell.content ?? [], labels, images, { width: CELL_IMAGE_MAX, height: CELL_IMAGE_MAX })
            tr.append(td)
          }
          body.append(tr)
        }
        table.append(body)
        parent.append(table)
        break
      }
      case 'image': {
        const id = String(n.attrs?.attachment ?? '').toLowerCase()
        const alt = typeof n.attrs?.alt === 'string' ? n.attrs.alt : null
        const img = images.get(id)
        const caption = captionOf(n)
        if (!img) {
          parent.append(el('p', 'ep-missing', labels.missingImage(alt)))
          if (caption) parent.append(el('p', 'ep-caption', caption))
          break
        }
        const figure = el('figure')
        const tag = el('img')
        const size = fitOnPage(img.width, img.height, box.width, box.height)
        tag.alt = alt ?? ''
        tag.width = size.width
        tag.height = size.height
        tag.src = `data:${MIME[img.type]};base64,${base64(img.bytes)}`
        figure.append(tag)
        // キャプション（TE-4）: 文字としてだけ（textContent）。
        if (caption) figure.append(el('figcaption', 'ep-caption', caption))
        parent.append(figure)
        break
      }
      default: {
        const text = (function textOf(x: DocNode): string {
          return typeof x.text === 'string' ? x.text : (x.content ?? []).map(textOf).join('')
        })(n)
        if (text) parent.append(el('p', undefined, text))
      }
    }
  }
}

/** 印刷用の中身（ページにはまだ入れない）。 */
export function buildPrintRoot(
  doc: ExportDoc,
  labels: ExportLabels,
  images: ReadonlyMap<string, ExportImage>,
): HTMLElement {
  const root = el('div', 'export-print')
  root.setAttribute(PRINT_ROOT_ATTR, '')
  root.setAttribute('aria-hidden', 'true')
  root.lang = document.documentElement.lang || 'ja'
  root.append(el('h1', 'ep-title', doc.title))
  const many = doc.tabs.length > 1
  for (const tab of doc.tabs) {
    const section = el('section', 'ep-tab')
    if (many) section.append(el('h1', 'ep-tab-title', tab.title))
    blocks(section, tab.nodes, labels, images)
    root.append(section)
  }
  return root
}

/** 済んでいない印刷の片付け（1つだけ）。 */
let pending: (() => void) | null = null

/** 印刷の画面を開く。閉じたら、印刷用の中身を外し、ページの題を戻す。 */
export async function printDoc(
  doc: ExportDoc,
  labels: ExportLabels,
  images: ReadonlyMap<string, ExportImage>,
  fileName: string,
  win: Window = window,
): Promise<void> {
  // 前の印刷の片付けが残っていれば、先に済ませる（題を戻し、見張りを外す）。
  pending?.()
  for (const old of document.querySelectorAll(`[${PRINT_ROOT_ATTR}]`)) old.remove()
  const root = buildPrintRoot(doc, labels, images)
  document.body.append(root)
  // 画像を描き終えてから印刷する（描けない画像は、そのまま進める）。
  await Promise.all([...root.querySelectorAll('img')].map((img) => img.decode?.().catch(() => {})))
  const title = document.title
  let done = false
  const media = typeof win.matchMedia === 'function' ? win.matchMedia('print') : null
  const onMedia = (e: MediaQueryListEvent) => {
    if (!e.matches) cleanup()
  }
  const onBack = () => cleanup()
  let fallback: ReturnType<typeof setTimeout> | undefined
  const cleanup = () => {
    if (done) return
    done = true
    if (pending === cleanup) pending = null
    document.title = title
    document.body.classList.remove(PRINTING_CLASS)
    root.remove()
    win.removeEventListener('afterprint', cleanup)
    media?.removeEventListener?.('change', onMedia)
    document.removeEventListener('pointerdown', onBack, true)
    document.removeEventListener('keydown', onBack, true)
    if (fallback !== undefined) clearTimeout(fallback)
  }
  pending = cleanup
  document.title = fileName
  document.body.classList.add(PRINTING_CLASS)
  win.addEventListener('afterprint', cleanup)
  media?.addEventListener?.('change', onMedia)
  win.print()
  // 片付けは afterprint（と、印刷の見た目が外れたとき）で行う。印刷の画面を待たずに print() が戻るブラウザーで、写す前に
  // 外さないように、すぐには片付けない（T2b-10 のレビュー1往復めの2）。来ないときの備えは、人がページに戻って押したとき・
  // 打ったときと、長めの時間。
  if (!done) {
    document.addEventListener('pointerdown', onBack, true)
    document.addEventListener('keydown', onBack, true)
    fallback = setTimeout(cleanup, PRINT_CLEANUP_FALLBACK_MS)
  }
}

/** afterprint が来ないときに片付けるまでの時間。 */
export const PRINT_CLEANUP_FALLBACK_MS = 60_000
