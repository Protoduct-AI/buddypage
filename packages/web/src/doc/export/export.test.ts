// 書き出し（T2b-10）の単体テスト: 見本の文書（全部の部品入り）を Markdown・Word・印刷の形にして、中身を確かめる。
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { addTab, assignIds, docModel, parseMarkdown, tabBody } from '@app/editor'
import * as Y from 'yjs'
import { t } from '@/i18n'
import { loadImages, loadNames } from './assets'
import { docxBlob, eastAsiaFont, xmlSafe } from './docx'
import { markdownFile, toMarkdown } from './markdown'
import {
  collectRefs,
  type ExportImage,
  type ExportLabels,
  fileBaseName,
  fileLines,
  fitOnPage,
  readExportDoc,
  sniffImage,
} from './model'
import { buildPrintRoot, printDoc, PRINT_ROOT_ATTR } from './print'
import { runExport } from './run'
import {
  HIDDEN_NAME,
  IMG_JPG,
  IMG_PNG,
  IMG_SVG,
  IMG_WEBP,
  JPG_BYTES,
  PERSON_HIDDEN,
  PERSON_SEEN,
  PNG_BYTES,
  SAMPLE_TITLE,
  SEEN_NAME,
  SVG_BYTES,
  WEBP_BYTES,
  fakeApi,
  sampleDoc,
} from './testing'

const tabTitle = (title: string, i: number) => title.trim() || `タブ ${i + 1}`
const labels: ExportLabels = {
  person: (id) => (id === PERSON_SEEN ? SEEN_NAME : '見られない人'),
  date: (d) => `日付:${d}`,
  missingImage: (alt) => `（画像: ${alt ?? ''}）`,
}
const pngImage: ExportImage = { bytes: PNG_BYTES, type: 'png', width: 4, height: 3 }
const jpgImage: ExportImage = { bytes: JPG_BYTES, type: 'jpg', width: 5, height: 2 }
const images = new Map<string, ExportImage>([
  [IMG_PNG, pngImage],
  [IMG_JPG, jpgImage],
])

describe('材料を読む', () => {
  test('タブの順に、題と中身を読み、画像とメンションの ID を集める', () => {
    const doc = readExportDoc(sampleDoc(), 'T', tabTitle)
    expect(doc.tabs.map((t) => t.title)).toEqual(['本編', 'タブ 2'])
    expect(doc.tabs[0]!.nodes.length).toBeGreaterThan(10)
    const refs = collectRefs(doc)
    expect(refs.people).toEqual([PERSON_SEEN, PERSON_HIDDEN])
    expect(refs.images).toEqual([IMG_PNG, IMG_JPG, IMG_SVG, IMG_WEBP])
  })

  test('画像の種類と大きさは、頭のバイトで読む。SVG・HTML・壊れたものは入れない', () => {
    expect(sniffImage(PNG_BYTES)).toEqual({ type: 'png', width: 4, height: 3 })
    expect(sniffImage(JPG_BYTES)).toEqual({ type: 'jpg', width: 5, height: 2 })
    expect(sniffImage(new TextEncoder().encode('GIF89a\u0007\u0000\u0009\u0000rest'))).toEqual({
      type: 'gif',
      width: 7,
      height: 9,
    })
    expect(sniffImage(WEBP_BYTES)?.type).toBe('webp')
    expect(sniffImage(SVG_BYTES)).toBeNull()
    expect(sniffImage(new TextEncoder().encode('<html><script>alert(1)</script></html>'))).toBeNull()
    expect(sniffImage(PNG_BYTES.subarray(0, 10))).toBeNull()
    // 縦横が 0 や、とても大きい PNG は入れない。
    const huge = PNG_BYTES.slice()
    huge.set([0x7f, 0xff, 0xff, 0xff], 16)
    expect(sniffImage(huge)).toBeNull()
  })

  test('紙の幅に収める（大きくはしない）', () => {
    expect(fitOnPage(4, 3)).toEqual({ width: 4, height: 3 })
    expect(fitOnPage(1200, 600)).toEqual({ width: 600, height: 300 })
    expect(fitOnPage(500, 5000)).toEqual({ width: 82, height: 820 })
  })

  test('ファイルの名前: OS が使えない字・制御文字・向きの字を除き、空なら代わりの名前', () => {
    expect(fileBaseName('a/b\\c:d*e?f"g<h>i|j', 'x')).toBe('a b c d e f g h i j')
    expect(fileBaseName('  ..‮evil\u0000.docx  ', 'x')).toBe('evil .docx')
    expect(fileBaseName('   ', '無題の文書')).toBe('無題の文書')
    expect(Array.from(fileBaseName('あ'.repeat(200), 'x')).length).toBe(80)
  })
})

describe('Markdown', () => {
  const doc = readExportDoc(sampleDoc(), SAMPLE_TITLE, tabTitle)

  test('題・タブ・部品が入り、メンションは名前の文字だけ（人の ID を書かない。見られない人は名前を出さない）', () => {
    const { markdown } = toMarkdown(doc, labels, images)
    expect(markdown.startsWith('# 見本: 四半期の振り返り')).toBe(true)
    expect(markdown).toContain('# 本編')
    expect(markdown).toContain('# タブ 2')
    expect(markdown).toContain(`@${SEEN_NAME}`)
    expect(markdown).toContain('@見られない人')
    expect(markdown).toContain('2026-12-01')
    expect(markdown).not.toContain(PERSON_SEEN)
    expect(markdown).not.toContain(PERSON_HIDDEN)
    expect(markdown).not.toContain('person:')
    expect(markdown).not.toContain(HIDDEN_NAME)
    expect(markdown).toContain('| りんご | 3 | **赤** |')
    expect(markdown).toContain('- [x] 終わったこと')
    expect(markdown).toContain('```ts')
    expect(markdown).toContain('![PNG の画像](images/1.png)')
    expect(markdown).toContain('![JPEG の画像](images/2.jpg)')
    // 入れられなかった画像は説明の文字。添付の ID は残さない。
    expect(markdown).toContain('（画像: SVG は入れない）')
    expect(markdown).not.toContain('attachment:')
  })

  test('画像があれば zip（.md と images/）、無ければ .md だけ', () => {
    const zipped = markdownFile(doc, labels, images, '見本')
    expect(zipped.name).toBe('見本.zip')
    return zipped.blob.arrayBuffer().then((buf) => {
      const files = unzipSync(new Uint8Array(buf))
      expect(Object.keys(files).sort()).toEqual(['images/1.png', 'images/2.jpg', '見本.md'])
      expect(files['images/1.png']).toEqual(PNG_BYTES)
      expect(strFromU8(files['見本.md']!)).toContain('images/1.png')
      const plain = markdownFile(doc, labels, new Map(), '見本')
      expect(plain.name).toBe('見本.md')
      expect(plain.blob.type).toContain('text/markdown')
    })
  })
})

async function docxParts(blob: Blob) {
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  return { files, xml: strFromU8(files['word/document.xml']!) }
}

describe('Word', () => {
  test('見本の文書: 題・タブ（改ページ）・見出し・表・リスト・画像・チップが入り、人の ID と見られない人の名前は入らない', async () => {
    const doc = readExportDoc(sampleDoc(), SAMPLE_TITLE, tabTitle)
    const { files, xml } = await docxParts(await docxBlob(doc, labels, images))
    expect(xml).toContain('見本: 四半期の振り返り &lt;script&gt;')
    expect(xml).toContain('<w:pStyle w:val="Title"/>')
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>')
    expect(xml).toContain('<w:pStyle w:val="Heading3"/>')
    expect(xml).toContain('<w:pageBreakBefore/>')
    expect(xml).toContain('本編')
    expect(xml).toContain('タブ 2')
    expect(xml).toContain('<w:tbl>')
    expect(xml).toContain('w:numId')
    expect(xml).toContain('☑ ')
    expect(xml).toContain('☐ ')
    expect(xml).toContain(`@${SEEN_NAME}`)
    expect(xml).toContain('@見られない人')
    expect(xml).toContain('日付:2026-12-01')
    expect(xml).not.toContain(PERSON_SEEN)
    expect(xml).not.toContain(PERSON_HIDDEN)
    expect(xml).not.toContain(HIDDEN_NAME)
    expect(xml).not.toContain(IMG_PNG)
    expect(xml).toContain('（画像: SVG は入れない）')
    expect(xml).toContain('<w:strike/>')
    expect(xml).toContain('<w:i/>')
    // 画像は2枚（PNG と JPEG）だけ。
    const media = Object.keys(files).filter((k) => k.startsWith('word/media/'))
    expect(media.length).toBe(2)
    // リンクは外の URL だけ（文書の中へのリンクは文字のまま）。
    const rels = strFromU8(files['word/_rels/document.xml.rels']!)
    expect(rels).toContain('https://example.com/a?b=1')
    expect(rels).not.toContain('#top')
    // 番号は「3」から始まる。
    expect(strFromU8(files['word/numbering.xml']!)).toContain('<w:start w:val="3"/>')
  })

  test('日本語の書体は、Mac なら Hiragino Sans、ほかは Yu Gothic', async () => {
    expect(eastAsiaFont('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('Hiragino Sans')
    expect(eastAsiaFont('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Yu Gothic')
    const doc = readExportDoc(sampleDoc(), 'T', tabTitle)
    const { files } = await docxParts(await docxBlob(doc, labels, images, { eastAsia: 'Yu Gothic' }))
    expect(strFromU8(files['word/styles.xml']!)).toContain('w:eastAsia="Yu Gothic"')
  })

  test('XML に入れられない字（U+FFFE・制御文字・相手の無いサロゲート）は落とし、Word が開ける形にする', async () => {
    expect(xmlSafe('a\u0001b\u0008c\uFFFEd\uD800e\uDC00f\u0009g\n😀')).toBe('abcdef\u0009g\n😀')
    const bad = 'x\u0001y\uFFFEz\uFFFF\uD800'
    const doc = {
      title: `題${bad}`,
      tabs: [
        {
          title: `タブ${bad}`,
          nodes: [
            { type: 'paragraph', content: [{ type: 'text', text: `本文${bad}` }] },
            { type: 'codeBlock', content: [{ type: 'text', text: `code${bad}` }] },
            { type: 'image', attrs: { attachment: IMG_PNG, alt: `代替${bad}` } },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'link',
                  marks: [{ type: 'link', attrs: { href: 'https://example.com/\uFFFE' } }],
                },
              ],
            },
          ],
        },
        { title: 'b', nodes: [] },
      ],
    }
    const { files } = await docxParts(await docxBlob(doc, labels, images))
    const invalid =
      // biome-ignore lint/suspicious/noControlCharactersInRegex: XML に入れられない字を探すための式
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    for (const [name, bytes] of Object.entries(files)) {
      if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue
      expect({ name, bad: invalid.test(strFromU8(bytes)) }).toEqual({ name, bad: false })
    }
    const xml = strFromU8(files['word/document.xml']!)
    expect(xml).toContain('本文xyz')
    expect(xml).toContain('題xyz')
  })

  test('作った人の名前などは、ファイルに残さない', async () => {
    const doc = readExportDoc(sampleDoc(), 'T', tabTitle)
    const { files } = await docxParts(await docxBlob(doc, labels, images))
    const core = strFromU8(files['docProps/core.xml']!)
    expect(core).not.toMatch(/<dc:creator>[^<]+<\/dc:creator>/)
    expect(core).not.toMatch(/<cp:lastModifiedBy>[^<]+<\/cp:lastModifiedBy>/)
  })
})

describe('印刷（PDF）', () => {
  test('文字は文字のまま（HTML として読まない）。画像は data: の画像、リンクは許す URL だけ', () => {
    const doc = readExportDoc(sampleDoc(), SAMPLE_TITLE, tabTitle)
    const root = buildPrintRoot(doc, labels, images)
    expect(root.querySelector('script')).toBeNull()
    expect(root.querySelector('.ep-title')?.textContent).toBe(SAMPLE_TITLE)
    expect(root.textContent).toContain('<script>alert(2)</script>')
    const imgs = [...root.querySelectorAll('img')]
    expect(imgs.length).toBe(2)
    for (const img of imgs) expect(img.getAttribute('src')!.startsWith('data:image/')).toBe(true)
    const links = [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))
    expect(links).toEqual(['https://example.com/a?b=1'])
    expect(root.querySelectorAll('.ep-tab').length).toBe(2)
    expect(root.querySelector('ol')?.getAttribute('start')).toBe('3')
    expect(root.querySelectorAll('th').length).toBe(3)
    expect(root.textContent).toContain(`@${SEEN_NAME}`)
    expect(root.textContent).not.toContain(HIDDEN_NAME)
    expect(root.innerHTML).not.toContain(PERSON_HIDDEN)
  })

  test('印刷の間だけ、中身をページに入れ、題を替える。閉じたら戻す', async () => {
    const doc = readExportDoc(sampleDoc(), 'T', tabTitle)
    document.title = 'もとの題'
    let seen: { title: string; root: boolean; printing: boolean } | null = null
    const win = Object.assign(new EventTarget(), {
      print() {
        seen = {
          title: document.title,
          root: document.querySelector(`[${PRINT_ROOT_ATTR}]`) !== null,
          printing: document.body.classList.contains('export-printing'),
        }
        this.dispatchEvent(new Event('afterprint'))
      },
    }) as unknown as Window
    await printDoc(doc, labels, images, '見本の名前', win)
    expect(seen!).toEqual({ title: '見本の名前', root: true, printing: true })
    expect(document.title).toBe('もとの題')
    expect(document.querySelector(`[${PRINT_ROOT_ATTR}]`)).toBeNull()
    expect(document.body.classList.contains('export-printing')).toBe(false)
  })
})

describe('印刷の後片付け（print() がすぐ戻るブラウザー）', () => {
  test('afterprint が来ないうちは外さない。人がページに戻って押したら片付く。次の印刷の前にも片付く', async () => {
    const doc = readExportDoc(sampleDoc(), 'T', tabTitle)
    document.title = 'もとの題'
    const win = Object.assign(new EventTarget(), { print() {} }) as unknown as Window
    await printDoc(doc, labels, images, '一つめ', win)
    expect(document.querySelector(`[${PRINT_ROOT_ATTR}]`)).not.toBeNull()
    expect(document.title).toBe('一つめ')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(document.querySelector(`[${PRINT_ROOT_ATTR}]`)).toBeNull()
    expect(document.title).toBe('もとの題')
    // 2回続けて: 1回めの片付けが、2回めの題を壊さない。
    await printDoc(doc, labels, images, '一つめ', win)
    await printDoc(doc, labels, images, '二つめ', win)
    expect(document.querySelectorAll(`[${PRINT_ROOT_ATTR}]`).length).toBe(1)
    expect(document.title).toBe('二つめ')
    win.dispatchEvent(new Event('afterprint'))
    expect(document.title).toBe('もとの題')
    expect(document.querySelector(`[${PRINT_ROOT_ATTR}]`)).toBeNull()
  })
})

describe('名前と画像を読む（同じオリジンだけ）', () => {
  test('名前: 頼んだ ID だけを受ける。答えに無い人は入らない。読めなければ空', async () => {
    const api = fakeApi({
      people: [
        { id: PERSON_SEEN, name: SEEN_NAME },
        { id: 'p-not-asked', name: 'まぎれた人' },
      ],
    })
    const names = await loadNames('d1', [PERSON_SEEN, PERSON_HIDDEN], api.fetcher)
    expect([...names]).toEqual([[PERSON_SEEN, SEEN_NAME]])
    expect(api.calls.every((u) => u.startsWith('/api/artifacts/d1/people?ids='))).toBe(true)
    const failed = await loadNames('d1', [PERSON_SEEN], fakeApi({ peopleStatus: 500 }).fetcher)
    expect(failed.size).toBe(0)
  })

  test('名前は 200 人ずつ引く', async () => {
    const api = fakeApi({ people: [] })
    await loadNames(
      'd1',
      Array.from({ length: 450 }, (_, i) => `p${i}`),
      api.fetcher,
    )
    expect(api.calls.length).toBe(3)
  })

  test('画像: その文書の添付の道だけを読み、SVG と読めないものは入れない。WebP は PNG に描き直す', async () => {
    const api = fakeApi()
    const out = await loadImages('d1', [IMG_PNG, IMG_JPG, IMG_SVG, IMG_WEBP, 'f'.repeat(32), 'not-an-id'], {
      fetcher: api.fetcher,
      toPng: async (_bytes, type) => (type === 'webp' ? pngImage : null),
    })
    expect([...out.images.keys()]).toEqual([IMG_PNG, IMG_JPG, IMG_WEBP])
    expect(out.images.get(IMG_WEBP)?.type).toBe('png')
    expect(out.skipped).toBe(3)
    expect(api.calls.every((u) => u.startsWith('/api/artifacts/d1/attachments/'))).toBe(true)
  })

  test('大きすぎる画像は入れない', async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1)
    big.set(PNG_BYTES)
    const out = await loadImages('d1', [IMG_PNG], { fetcher: fakeApi({ images: { [IMG_PNG]: big } }).fetcher })
    expect(out.images.size).toBe(0)
    expect(out.skipped).toBe(1)
  })
})

describe('通しで書き出す', () => {
  test('Markdown: 見られない人の名前は、手元の古い名前ではなく、今読み直した答えで決まる', async () => {
    const api = fakeApi({ people: [] }) // 共有を外された直後: だれも見られない
    const saved: { name: string; blob: Blob }[] = []
    const result = await runExport({
      artifactId: 'd1',
      doc: sampleDoc(),
      title: '見本',
      format: 'markdown',
      tabTitle,
      fetcher: api.fetcher,
      toPng: async () => null,
      save: (name, blob) => saved.push({ name, blob }),
    })
    expect(result.file).toBe('見本.zip')
    expect(result.skippedImages).toBe(2)
    const files = unzipSync(new Uint8Array(await saved[0]!.blob.arrayBuffer()))
    const md = strFromU8(files['見本.md']!)
    expect(md).not.toContain(SEEN_NAME)
    expect(md).toContain(`@${t('doc.mention.hidden')}`)
  })

  test('Word: .docx の名前で保存する', async () => {
    const saved: string[] = []
    const result = await runExport({
      artifactId: 'd1',
      doc: sampleDoc(),
      title: 'a/b',
      format: 'docx',
      tabTitle,
      fetcher: fakeApi().fetcher,
      toPng: async () => null,
      save: (name) => saved.push(name),
    })
    expect(saved).toEqual(['a b.docx'])
    expect(result.file).toBe('a b.docx')
  })
})

describe('押した時にだけ読み込む', () => {
  test('docx と fflate を読み込むのは、書き出しの束（run.ts から先）だけ', () => {
    const src = join(import.meta.dir, '..', '..')
    const offenders: string[] = []
    const walkDir = (dir: string) => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, name.name)
        if (name.isDirectory()) walkDir(path)
        else if (/\.(ts|tsx)$/.test(name.name) && !/\.test\.tsx?$/.test(name.name)) {
          const text = readFileSync(path, 'utf8')
          if (/from ['"](docx|fflate)['"]/.test(text)) offenders.push(path.slice(src.length + 1))
        }
      }
    }
    walkDir(src)
    // 取り込み（T2b-11）も、選んだ時にだけ読み込む束（doc/import/run.ts から先）で fflate を使う。testing.ts はテストだけ。
    expect(offenders.sort()).toEqual([
      'doc/export/docx.ts',
      'doc/export/markdown.ts',
      'doc/import/read.ts',
      'doc/import/testing.ts',
      'doc/import/zip.ts',
    ])
    // 入口（帯が読む index.ts）は、本体を静かに読み込まない（動的な import だけ）。
    const entry = readFileSync(join(import.meta.dir, 'index.ts'), 'utf8')
    expect(entry).not.toMatch(/from '\.\/(run|docx|markdown|print|assets)'/)
    expect(entry).toContain("import('./run')")
  })
})

describe('ファイルのブロック（TD-2）: 名前の1行だけ', () => {
  const FILE = 'f'.repeat(32)
  const fileDoc = () => {
    const doc = new Y.Doc()
    const tab = addTab(doc, 'one')
    docModel.insert(
      tabBody(doc, tab),
      0,
      assignIds(
        parseMarkdown(
          `前の段落\n\n[報告書 \\*2026\\*.pdf](attachment:${FILE})\n\n[](attachment:${FILE})\n\n> [引用の中.mp4](attachment:${FILE})`,
        ),
      ),
    )
    return readExportDoc(doc, 'T', tabTitle)
  }

  test('読むときに、ファイルは名前の段落になる（名前なしは落とす。入れ子の中も）。添付の ID は残らない', () => {
    const doc = fileDoc()
    expect(JSON.stringify(doc)).not.toContain(FILE)
    expect(JSON.stringify(doc)).not.toContain('"file"')
    expect(doc.tabs[0]!.nodes.map((n) => n.type)).toEqual(['paragraph', 'paragraph', 'blockquote'])
    expect(collectRefs(doc).images).toEqual([])
    expect(fileLines([{ type: 'file', attrs: { attachment: FILE, name: null } }])).toEqual([])
  })

  test('Markdown・Word・印刷の3つとも、名前の文字だけ（attachment: の道を書かない）', async () => {
    const doc = fileDoc()
    const { markdown } = toMarkdown(doc, labels, new Map())
    expect(markdown).toContain('報告書 \\*2026\\*.pdf')
    expect(markdown).toContain('> 引用の中.mp4')
    expect(markdown).not.toContain('attachment:')
    const { xml } = await docxParts(await docxBlob(doc, labels, new Map()))
    expect(xml).toContain('報告書 *2026*.pdf')
    expect(xml).not.toContain(FILE)
    const root = buildPrintRoot(doc, labels, new Map())
    expect(root.textContent).toContain('報告書 *2026*.pdf')
    expect(root.innerHTML).not.toContain(FILE)
  })
})
