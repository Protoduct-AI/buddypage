// 書き出しの、囲み・キャプション・画像の横並び・表の中の画像（TE-4。SPEC_doc_rich_v01 S6）。
import { describe, expect, test } from 'bun:test'
import { docModel, parseMarkdown } from '@app/editor'
import { strFromU8, unzipSync } from 'fflate'
import * as Y from 'yjs'
import { addTab, tabBody } from '@app/editor'
import { docxBlob } from './docx'
import { toMarkdown } from './markdown'
import { type ExportImage, type ExportLabels, readExportDoc } from './model'
import { buildPrintRoot } from './print'
import { IMG_JPG, IMG_PNG, JPG_BYTES, PNG_BYTES } from './testing'

const MISSING = 'e'.repeat(32)
const MD = [
  '> [!WARNING]',
  '> 控えを <b>取る</b>',
  '',
  `![一](attachment:${IMG_PNG} "一の説明") ![二](attachment:${IMG_JPG}) ![無い](attachment:${MISSING})`,
  '',
  '| 画面 | 説明 |',
  '|---|---|',
  `| ![表](attachment:${IMG_PNG} "表の説明") | 文 |`,
  '',
].join('\n')

const labels: ExportLabels = {
  person: () => '人',
  date: (d) => d,
  missingImage: (alt) => `（画像: ${alt ?? ''}）`,
  callout: (kind) => `種類:${kind}`,
}
const images = new Map<string, ExportImage>([
  [IMG_PNG, { bytes: PNG_BYTES, type: 'png', width: 800, height: 600 }],
  [IMG_JPG, { bytes: JPG_BYTES, type: 'jpg', width: 5, height: 2 }],
])

function doc() {
  const d = new Y.Doc()
  const tab = addTab(d, '本編', 'tab1')
  docModel.insert(tabBody(d, tab), 0, docModel.parseMarkdown(MD))
  return readExportDoc(d, '題', (t) => t)
}

describe('Markdown export', () => {
  test('callout, gallery and cell image are written back; a missing image in a row goes after the row as text', () => {
    const { markdown, files } = toMarkdown(doc(), labels, images)
    expect(markdown).toContain('> [!WARNING]')
    expect(markdown).toContain('![一](images/1.png "一の説明") ![二](images/2.jpg)')
    expect(markdown).toContain('（画像: 無い）')
    expect(markdown).toContain('| ![表](images/1.png "表の説明") | 文 |')
    expect([...files.keys()]).toEqual(['images/1.png', 'images/2.jpg'])
    // 書いた Markdown は、また読める（並びは2枚の並び、囲みは囲み）。
    const back = parseMarkdown(markdown.replace(/images\/\d\.(png|jpg)/g, `attachment:${IMG_PNG}`))
    expect(back.map((n) => n.type)).toContain('callout')
    expect(back.map((n) => n.type)).toContain('gallery')
  })
})

describe('print (PDF)', () => {
  test('a callout has a border and its name even without background colours; captions are text; rows have columns', () => {
    const root = buildPrintRoot(doc(), labels, images)
    const callout = root.querySelector('.ep-callout.ep-callout-warning')!
    expect(callout.querySelector('.ep-callout-name')!.textContent).toBe('種類:warning')
    expect(callout.querySelector('b')).toBeNull()
    expect(callout.textContent).toContain('控えを')
    const grid = root.querySelector('.ep-gallery')!
    expect(grid.getAttribute('data-cols')).toBe('3')
    expect(grid.querySelectorAll('img')).toHaveLength(2)
    expect(grid.querySelector('.ep-missing')!.textContent).toBe('（画像: 無い）')
    expect([...root.querySelectorAll('figcaption.ep-caption')].map((c) => c.textContent)).toEqual([
      '一の説明',
      '表の説明',
    ])
    const cellImg = root.querySelector('td img') as HTMLImageElement
    expect(cellImg.width).toBeLessThanOrEqual(240)
    expect(cellImg.height).toBeLessThanOrEqual(240)
    const rowImg = grid.querySelector('img') as HTMLImageElement
    expect(rowImg.width).toBeLessThanOrEqual(200)
  })
})

describe('Word', () => {
  test('callout as a bordered one-cell table with its name, a row as a borderless table, captions, cell images', async () => {
    const blob = await docxBlob(doc(), labels, images)
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    const xml = strFromU8(files['word/document.xml']!)
    expect(xml).toContain('種類:warning')
    expect(xml).toContain('一の説明')
    expect(xml).toContain('表の説明')
    expect(xml).toContain('（画像: 無い）')
    expect((xml.match(/<w:tbl>/g) ?? []).length).toBe(3)
    expect(xml).toContain('w:val="none"')
    const media = Object.keys(files).filter((k) => k.startsWith('word/media/'))
    expect(media.length).toBeGreaterThanOrEqual(2)
    // セルの中の画像は 240px（= 2286000 EMU）まで。
    const extents = [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])])
    expect(extents.some(([cx, cy]) => cx! <= 2286000 && cy! <= 2286000 && cx! > 1000000)).toBe(true)
  })

  test('tables next to each other (callout, row, table) get an empty paragraph between them (Word would join them)', async () => {
    const d = new Y.Doc()
    const tab = addTab(d, '本編', 'tab1')
    const md = ['> [!NOTE]', '> 一', '', '> [!TIP]', '> 二', '', '| a | b |', '|---|---|', '| 1 | 2 |', ''].join('\n')
    docModel.insert(tabBody(d, tab), 0, docModel.parseMarkdown(md))
    const blob = await docxBlob(readExportDoc(d, '題', (t) => t), labels, images)
    const xml = strFromU8(unzipSync(new Uint8Array(await blob.arrayBuffer()))['word/document.xml']!)
    expect((xml.match(/<w:tbl>/g) ?? []).length).toBe(3)
    expect(xml).not.toMatch(/<\/w:tbl>\s*<w:tbl>/)
  })
})
