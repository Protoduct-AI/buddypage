// 取り込み（T2b-11）の読み方: Markdown・書き出しの束・Word を、通信なしで読む。悪いファイルで、落ちない・入らない。
import { describe, expect, test } from 'bun:test'
import { type DocNode, isSafeUrl, serializeMarkdown } from '@app/editor'
import { unzipSync, zipSync } from 'fflate'
import { docxBlob } from '../export/docx'
import { markdownFile } from '../export/markdown'
import { type ExportImage, type ExportLabels, readExportDoc } from '../export/model'
import { IMG_PNG, PNG_BYTES, SAMPLE_TITLE, sampleDoc } from '../export/testing'
import { cleanTitle } from './clean'
import { IMPORT_MAX_BYTES, IMPORT_MAX_IMAGES, ImportError, type ImportProblem } from './model'
import { inertBody, readImportFile, resolvePath, scrubHtml } from './read'
import { hyperlink, imageRel, linkRel, makeDocx, para, picture, PNG, PNG_DATA_URL } from './testing'
import { Tally } from './model'

const md = (text: string) => new TextEncoder().encode(text)

async function problemOf(name: string, bytes: Uint8Array): Promise<ImportProblem | 'none'> {
  try {
    await readImportFile(name, bytes)
  } catch (err) {
    if (err instanceof ImportError) return err.problem
    throw err
  }
  return 'none'
}

/** 中身の全部の文字。 */
const allText = (nodes: readonly DocNode[]): string =>
  nodes.map((n) => (n.text ?? '') + (n.content ? allText(n.content) : '')).join('')

/** 全部のリンクの URL。 */
const allLinks = (nodes: readonly DocNode[]): string[] =>
  nodes.flatMap((n) => [
    ...(n.marks ?? []).filter((m) => m.type === 'link').map((m) => String(m.attrs?.href)),
    ...(n.content ? allLinks(n.content) : []),
  ])

const types = (nodes: readonly DocNode[]): string[] =>
  nodes.flatMap((n) => [n.type, ...(n.content ? types(n.content) : [])])

const count = (r: { tally: Tally }, kind: Parameters<Tally['get']>[0]) => r.tally.get(kind)

describe('形を決める・大きさ', () => {
  test('拡張子で決める。知らない形は unsupported、Word の名前で zip でないものは broken', async () => {
    expect(await problemOf('a.txt', md('x'))).toBe('unsupported')
    expect(await problemOf('a.doc', md('x'))).toBe('unsupported')
    expect(await problemOf('a.html', md('<script></script>'))).toBe('unsupported')
    expect(await problemOf('a.docx', md('not a zip'))).toBe('broken')
    expect(await problemOf('a.zip', md('not a zip'))).toBe('broken')
  })

  test('5 MiB を越えるものは、読む前に断る', async () => {
    expect(await problemOf('a.md', new Uint8Array(IMPORT_MAX_BYTES + 1))).toBe('tooLarge')
    expect(await problemOf('a.md', md('ok'))).toBe('none')
  })

  test('UTF-8 でない・NUL を含む Markdown は broken', async () => {
    expect(await problemOf('a.md', new Uint8Array([0xff, 0xfe, 0x41]))).toBe('broken')
    expect(await problemOf('a.md', md('a\u0000b'))).toBe('broken')
  })
})

describe('Markdown', () => {
  test('頭の # を題にする。無ければファイルの名前', async () => {
    const a = await readImportFile('メモ.md', md('# 週の振り返り\n\n本文'))
    expect(a.title).toBe('週の振り返り')
    expect(allText(a.nodes)).toBe('本文')
    const b = await readImportFile('メモ.md', md('## 小見出し\n\n本文'))
    expect(b.title).toBe('メモ')
  })

  test('危ないリンクはリンクを外して文字を残す。良いリンクは残す', async () => {
    const r = await readImportFile(
      'a.md',
      md('[悪い](javascript:alert(1)) [データ](data:text/html,<b>) [良い](https://example.com/) [中](#x)'),
    )
    expect(allLinks(r.nodes)).toEqual(['https://example.com/', '#x'])
    expect(allText(r.nodes)).toContain('悪い')
    expect(count(r, 'unsafeLink')).toBe(2)
    for (const href of allLinks(r.nodes)) expect(isSafeUrl(href)).toBe(true)
  })

  test('HTML は文字のまま（部品にしない）。スクリプトも動かない', async () => {
    ;(globalThis as { __pwned?: boolean }).__pwned = false
    const r = await readImportFile(
      'a.md',
      md('<script>globalThis.__pwned = true</script>\n\n<img src=x onerror="globalThis.__pwned=true">\n\n本文'),
    )
    expect(types(r.nodes)).not.toContain('image')
    expect(allText(r.nodes)).toContain('<script>')
    expect((globalThis as { __pwned?: boolean }).__pwned).toBe(false)
    expect(count(r, 'converted')).toBeGreaterThan(0)
  })

  test('画像: data: の PNG は画像に。外の URL はリンク、ファイルに無い道・SVG の data: は入れない', async () => {
    const r = await readImportFile(
      'a.md',
      md(
        `![点](${PNG_DATA_URL})\n\n![外](https://example.com/a.png)\n\n![無い](./b.png)\n\n![svg](data:image/svg+xml;base64,PHN2Zz4=)\n`,
      ),
    )
    const images = r.nodes.filter((n) => n.type === 'image')
    expect(images.length).toBe(1)
    expect(images[0]!.attrs?.alt).toBe('点')
    expect([...r.images.values()][0]).toEqual(PNG)
    expect(count(r, 'imageExternal')).toBe(1)
    expect(count(r, 'imageMissing')).toBe(1)
    expect(count(r, 'imageUnsupported')).toBe(1)
    expect(count(r, 'unsafeLink')).toBe(0)
    expect(allLinks(r.nodes)).toEqual(['https://example.com/a.png'])
  })

  test('ほかの文書の添付の ID（attachment:）は入れない。メンションは「@」の文字にする', async () => {
    const r = await readImportFile(
      'a.md',
      md(`![x](attachment:${'a'.repeat(32)})\n\nこんにちは @[だれか](person:p-1)\n`),
    )
    expect(types(r.nodes)).not.toContain('image')
    expect(types(r.nodes)).not.toContain('mention')
    expect(allText(r.nodes)).toBe('こんにちは @')
    expect(count(r, 'imageMissing')).toBe(1)
    expect(count(r, 'mention')).toBe(1)
  })

  test(`画像は ${IMPORT_MAX_IMAGES} 枚まで（越えた分は数える）`, async () => {
    // 中身の違う PNG（末尾の 1 バイトだけ違う）を、上限 + 2 枚。
    const lines: string[] = []
    for (let i = 0; i < IMPORT_MAX_IMAGES + 2; i++) {
      const b = new Uint8Array([...PNG, i & 0xff, i >> 8])
      lines.push(`![${i}](data:image/png;base64,${btoa(String.fromCharCode(...b))})`)
    }
    const r = await readImportFile('a.md', md(lines.join('\n\n')))
    expect(r.images.size).toBe(IMPORT_MAX_IMAGES)
    expect(count(r, 'imageTooMany')).toBe(2)
  })

  test('読めないほど深い入れ子（引用 2 万段）は、中身を黙って消さずに broken で断る', async () => {
    const text = `# 題\n\n大事な本文\n\n${'>'.repeat(20_000)} x\n\n後ろの段落\n`
    expect(await problemOf('a.md', md(text))).toBe('broken')
  })

  test('深すぎる入れ子のような、決まりに合わない塊は落として数える（落ちない）', async () => {
    let deep = ''
    for (let i = 0; i < 40; i++) deep += `${'  '.repeat(i)}- ${i}\n`
    const r = await readImportFile('a.md', md(`${deep}\n\n後ろの段落`))
    expect(allText(r.nodes)).toContain('後ろの段落')
    expect(count(r, 'block')).toBe(1)
  })
})

describe('書き出しの束（.zip。T2b-10 の Markdown の書き出し）', () => {
  const labels: ExportLabels = { person: () => 'だれか', date: (d) => d, missingImage: () => '（画像）' }
  const png: ExportImage = { bytes: PNG_BYTES, type: 'png', width: 4, height: 3 }

  test('書き出した束を取り込むと、題・本文・画像が戻る', async () => {
    const doc = readExportDoc(sampleDoc(), SAMPLE_TITLE, (t, i) => t || `タブ ${i + 1}`)
    const file = markdownFile(doc, labels, new Map([[IMG_PNG, png]]), '見本')
    expect(file.name).toBe('見本.zip')
    const r = await readImportFile(file.name, new Uint8Array(await file.blob.arrayBuffer()))
    expect(r.format).toBe('bundle')
    expect(r.title).toContain('見本: 四半期の振り返り')
    expect(allText(r.nodes)).toContain('ふつうの段落。')
    expect(types(r.nodes)).toEqual(expect.arrayContaining(['table', 'taskList', 'codeBlock', 'blockquote', 'image']))
    expect([...r.images.values()]).toEqual([PNG_BYTES])
    // 書き出しで落とした画像（JPEG など）は、説明の文字になっている（取り込みでは数えない）。
    expect(count(r, 'imageMissing')).toBe(0)
  })

  test('束の外を指す道（../）は読まない。Markdown が 0 か 2 つなら断る', async () => {
    const z = zipSync({
      'd/a.md': md('![x](../../secret.png)\n\n![y](img/p.png)'),
      'secret.png': PNG,
      'd/img/p.png': PNG,
    })
    const r = await readImportFile('a.zip', z)
    expect(r.images.size).toBe(1)
    expect(count(r, 'imageMissing')).toBe(1)
    expect(await problemOf('a.zip', zipSync({ 'p.png': PNG }))).toBe('noMarkdownInZip')
    expect(await problemOf('a.zip', zipSync({ 'a.md': md('a'), 'b.md': md('b') }))).toBe('noMarkdownInZip')
  })

  test('道の決まり', () => {
    expect(resolvePath('d/', './img/a%20b.png')).toBe('d/img/a b.png')
    expect(resolvePath('d/', '../x.png')).toBe('x.png')
    expect(resolvePath('d/', '../../x.png')).toBeNull()
    expect(resolvePath('', '/etc/passwd')).toBeNull()
    expect(resolvePath('', 'file:///etc/passwd')).toBeNull()
    expect(resolvePath('', '%E0%A4%A')).toBeNull()
  })
})

describe('Word（.docx）', () => {
  test('段落・見出し・リンク・画像を読む。危ないリンク・使えない画像・知らない部品は入れない', async () => {
    const docx = makeDocx({
      body:
        para('はじめの段落') +
        hyperlink('rL1', '悪いリンク') +
        hyperlink('rL2', '良いリンク') +
        picture('rI1', 'ねこの絵') +
        picture('rI2', 'EMF の絵') +
        '<w:altChunk r:id="rA"/>',
      rels:
        linkRel('rL1', 'javascript:alert(1)') +
        linkRel('rL2', 'https://example.com/') +
        imageRel('rI1', 'media/a.png') +
        imageRel('rI2', 'media/b.emf') +
        '<Relationship Id="rA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="x.html"/>',
      files: {
        'word/media/a.png': PNG,
        'word/media/b.emf': new Uint8Array([1, 0, 0, 0, 0x20, 0x45, 0x4d, 0x46]),
        // Word に埋めた HTML（スクリプト入り）。取り込まない。
        'word/x.html':
          '<html><body><script>globalThis.__pwned=true</script><img src=x onerror="globalThis.__pwned=true">埋めた HTML</body></html>',
      },
    })
    ;(globalThis as { __pwned?: boolean }).__pwned = false
    const r = await readImportFile('報告.docx', docx)
    expect(r.format).toBe('docx')
    expect(r.title).toBe('報告')
    expect(allText(r.nodes)).toContain('はじめの段落')
    expect(allText(r.nodes)).toContain('悪いリンク')
    expect(allText(r.nodes)).not.toContain('埋めた HTML')
    expect(allLinks(r.nodes)).toEqual(['https://example.com/'])
    expect(count(r, 'unsafeLink')).toBe(1)
    expect(count(r, 'imageUnsupported')).toBe(1)
    const images = r.nodes.filter((n) => n.type === 'image')
    expect(images.map((n) => n.attrs?.alt)).toEqual(['ねこの絵'])
    expect([...r.images.values()]).toEqual([PNG])
    // 画像の前後に、空の段落を残さない。
    expect(r.nodes.some((n) => n.type === 'paragraph' && !n.content?.length)).toBe(false)
    expect((globalThis as { __pwned?: boolean }).__pwned).toBe(false)
  })

  test('Word の文字にある HTML の形は、文字のまま（部品にならない）', async () => {
    const r = await readImportFile(
      'a.docx',
      makeDocx({ body: para('<img src=x onerror=alert(1)><script>alert(2)</script>') }),
    )
    expect(types(r.nodes)).toEqual(['paragraph', 'text'])
    expect(allText(r.nodes)).toBe('<img src=x onerror=alert(1)><script>alert(2)</script>')
    // Markdown に書いても、逃がされる（読み直して HTML にならない）。
    expect(serializeMarkdown(r.nodes)).not.toMatch(/^<img/)
  })

  test('外のファイルを指す画像（r:link）は読まない', async () => {
    const r = await readImportFile(
      'a.docx',
      makeDocx({ body: picture('rX', '外の絵', true), rels: imageRel('rX', 'file:///etc/passwd', true) }),
    )
    expect(r.images.size).toBe(0)
    expect(types(r.nodes)).not.toContain('image')
  })

  test('壊れた Word: 目録の無い zip、XML の壊れた本文、本文の無い zip は broken（落ちない）', async () => {
    expect(await problemOf('a.docx', makeDocx({ body: para('x'), noContentTypes: true }))).toBe('broken')
    const badXml = zipSync({
      '[Content_Types].xml': md('<Types/>'),
      '_rels/.rels': md(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
      'word/document.xml': md('<w:document><w:body><w:p>'),
    })
    expect(await problemOf('a.docx', badXml)).toBe('broken')
    expect(await problemOf('a.docx', zipSync({ '[Content_Types].xml': md('<Types/>') }))).toBe('broken')
  })

  test('XML の実体の爆弾と、深すぎる入れ子の Word は broken（固まらない・落ちない）', async () => {
    let dtd = '<!DOCTYPE w:document [<!ENTITY a0 "lol">'
    for (let i = 1; i < 10; i++) dtd += `<!ENTITY a${i} "${`&a${i - 1};`.repeat(10)}">`
    dtd += ']>'
    const files = unzipSync(makeDocx({ body: para('x') }))
    const xmlText = new TextDecoder().decode(files['word/document.xml'])
    files['word/document.xml'] = md(
      xmlText
        .replace('<w:document', `${dtd}<w:document`)
        .replace('<w:t xml:space="preserve">x</w:t>', '<w:t>&a9;</w:t>'),
    )
    const started = performance.now()
    expect(await problemOf('a.docx', zipSync(files))).toBe('broken')
    const deep = `${'<w:sdt><w:sdtContent>'.repeat(20_000)}${para('深い')}${'</w:sdtContent></w:sdt>'.repeat(20_000)}`
    expect(await problemOf('b.docx', makeDocx({ body: deep }))).toBe('broken')
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  test('本文が大きすぎる Word は、HTML の大きさで先に tooLong', async () => {
    // 1 段落 60 字 × 18 万段落 ≒ HTML 1,000 万字越え（縮めると小さい）。
    const big = makeDocx({ body: para('あ'.repeat(60)).repeat(180_000) })
    expect(big.length).toBeLessThan(IMPORT_MAX_BYTES)
    expect(await problemOf('big.docx', big)).toBe('tooLong')
  })

  test('zip 爆弾の Word は tooBigUnzipped、部品が多すぎる Word は tooManyFiles', async () => {
    const bomb = makeDocx({ body: para('x'), files: { 'word/media/zero.bin': new Uint8Array(60 * 1024 * 1024) } })
    expect(bomb.length).toBeLessThan(IMPORT_MAX_BYTES)
    expect(await problemOf('a.docx', bomb)).toBe('tooBigUnzipped')
    const many: Record<string, Uint8Array> = {}
    for (let i = 0; i < 2_001; i++) many[`word/x${i}.xml`] = md('<x/>')
    expect(await problemOf('a.docx', makeDocx({ body: para('x'), files: many }))).toBe('tooManyFiles')
  })

  test('書き出した Word（T2b-10）を取り込むと、題・見出し・表・リスト・画像・リンクが戻る', async () => {
    const labels: ExportLabels = { person: () => 'だれか', date: (d) => d, missingImage: () => '（画像）' }
    const png: ExportImage = { bytes: PNG_BYTES, type: 'png', width: 4, height: 3 }
    const doc = readExportDoc(sampleDoc(), SAMPLE_TITLE, (t, i) => t || `タブ ${i + 1}`)
    const blob = await docxBlob(doc, labels, new Map([[IMG_PNG, png]]))
    const r = await readImportFile('見本.docx', new Uint8Array(await blob.arrayBuffer()))
    expect(r.title).toContain('見本: 四半期の振り返り')
    expect(allText(r.nodes)).toContain('ふつうの段落。')
    expect(allText(r.nodes)).toContain('二つめのタブの本文。<script>alert(2)</script>')
    expect(types(r.nodes)).toEqual(expect.arrayContaining(['heading', 'table', 'bulletList', 'orderedList', 'image']))
    expect(allLinks(r.nodes)).toContain('https://example.com/a?b=1')
    expect([...r.images.values()]).toEqual([PNG_BYTES])
  })
})

describe('動かない文書と、知らない部品', () => {
  test('知らない部品を中身ごと落とし、危ないリンクと data-attachment の無い画像を数える', () => {
    const tally = new Tally()
    ;(globalThis as { __pwned?: boolean }).__pwned = false
    const body = inertBody(
      // happy-dom は <svg> の中の <script> の後ろを読まないので、<svg> を最後に置く（ブラウザーのテストは e2e で）。
      '<p>a<script>globalThis.__pwned=true</script></p><iframe srcdoc="<script>x</script>"></iframe><form><input></form><a href="javascript:alert(1)">l</a><a href="https://example.com">ok</a><img src="x" onerror="globalThis.__pwned=true"><img data-attachment="00000000-0000-4000-8000-000000000000"><svg><script>1</script></svg>',
    )
    scrubHtml(body, tally)
    expect(body.querySelector('script,iframe,form,input,svg')).toBeNull()
    expect(tally.get('unknownPart')).toBe(4)
    expect(tally.get('unsafeLink')).toBe(1)
    expect(tally.get('imageMissing')).toBe(1)
    expect(body.querySelectorAll('img').length).toBe(1)
    // 動かない文書は、本体の文書と別。
    expect(body.ownerDocument).not.toBe(document)
    expect((globalThis as { __pwned?: boolean }).__pwned).toBe(false)
  })

  test('題の決まり: 改行・制御文字は空白、200 字まで', () => {
    expect(cleanTitle(' 一行目\n二行目\u0007 ')).toBe('一行目 二行目')
    expect([...cleanTitle('あ'.repeat(300))].length).toBe(200)
  })
})
