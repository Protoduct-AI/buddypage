// TD-2（SPEC_files 5.4）: ファイルのブロック `file` の、文書の決まりと Markdown の書き方 `[名前](attachment:ID)`。
// 判定のうち、ここで見るもの: 属性は添付の ID と表示名の2つだけ（種類と大きさは持たない）。段落にそれ1つだけならブロック、
// 文の中なら名前の文字だけ。行き帰りで形が変わらない。取り込みは変えない。古い決まりの画面（y-tiptap）は知らない節を
// Yjs から消すので、ファイルは決まりの版 4 に入れ、版 3 の画面は部屋の門（TE-0）がつながせない
// （packages/api/src/routes/attachments.files.test.ts の「古い画面」）。
// FUZZ_N=10000 bun test test/files.test.ts — でたらめな文書を増やす（既定 500）
import { beforeAll, describe, expect, test } from 'bun:test'
import { getSchema } from '@tiptap/core'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { createDocEditor } from '../src/browser'
import { checkAttribute } from '../src/check'
import { editorOf } from '../src/internal'
import {
  markdownLosses,
  normalizeForMarkdown,
  parseMarkdown,
  type ReadNote,
  type ReadNoteCounts,
  serializeMarkdown,
  toMarkedMarkdown,
} from '../src/markdown'
import { assignIds, attachmentRefsOf, blockKind, canonical, fileBlocksOf, stripIds } from '../src/model'
import { readMarkdown } from '../src/read'
import {
  ATTACHMENT_NODE_TYPES,
  BLOCK_TYPES,
  cleanNodeAttrs,
  MAX_FILE_NAME,
  NODE_TYPES,
  normalizeFileName,
  SCHEMA_VERSION,
} from '../src/rules'
import { cleanPasted, extensions } from '../src/schema'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { validateBody, validateNodes } from '../src/validate'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'
import { dropKnownLosses, randomBlock, rng } from './helpers/random-doc'

const A = '0123456789abcdef0123456789abcdef'
const U = '0f8fad5b-d9cb-469f-a165-70867728950e'
const file = (attachment: unknown, name?: unknown): DocNode => ({
  type: 'file',
  attrs: name === undefined ? { attachment } : { attachment, name },
})
const t = (text: string): DocNode => ({ type: 'text', text })
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content })

function read(md: string) {
  const notes: ReadNote[] = []
  const counts: ReadNoteCounts = {}
  const nodes = parseMarkdown(md, notes, counts)
  return { nodes, notes, counts }
}

describe('決まり', () => {
  test('file は版4 の節（版3 は TE-1 だけで先に出た。SPEC_doc_rich_v01 10.1）。添付を指す節は画像とファイル', () => {
    expect(SCHEMA_VERSION).toBe(4)
    expect(BLOCK_TYPES).toContain('file')
    expect(NODE_TYPES).toContain('file')
    expect([...ATTACHMENT_NODE_TYPES]).toEqual(['image', 'file'])
    expect(blockKind(file(A, 'a'))).toBe('file')
  })

  test('属性は attachment と name の2つだけ（種類・大きさ・URL は置けない）', () => {
    expect(validateNodes([file(A, '報告書.pdf'), file(U, null), file(A)])).toEqual([])
    for (const key of ['mediaType', 'sizeBytes', 'size', 'src', 'href', 'url', 'alt', 'title'])
      expect(checkAttribute('file', key, 'x')?.reason).toBe('bad_attribute')
    expect(validateNodes([{ type: 'file', attrs: { attachment: A, mediaType: 'video/mp4' } }])[0]?.reason).toBe(
      'bad_attribute',
    )
  })

  test('添付の ID だけを指す（外の URL・形の合わない ID・無い ID は断る）', () => {
    for (const bad of ['https://e.com/a.pdf', `attachment:${A}`, A.toUpperCase(), 'abc', '', null, 1])
      expect(checkAttribute('file', 'attachment', bad)?.reason).toBe('bad_attribute')
    expect(checkAttribute('file', 'attachment', A)).toBeNull()
    expect(checkAttribute('file', 'attachment', U)).toBeNull()
    expect(validateNodes([{ type: 'file' }]).map((p) => p.reason)).toContain('bad_attribute')
    expect(validateNodes([{ type: 'file', attrs: { name: 'x' } }]).map((p) => p.reason)).toContain('bad_attribute')
  })

  test(`名前は ${MAX_FILE_NAME} 字まで（コードポイントで数える）の1行。制御文字と向きを変える字は置けない`, () => {
    expect(checkAttribute('file', 'name', 'x'.repeat(MAX_FILE_NAME))).toBeNull()
    expect(checkAttribute('file', 'name', '😀'.repeat(MAX_FILE_NAME))).toBeNull()
    expect(checkAttribute('file', 'name', null)).toBeNull()
    for (const bad of [
      'x'.repeat(MAX_FILE_NAME + 1),
      '😀'.repeat(MAX_FILE_NAME + 1),
      'a\nb',
      'a\tb',
      'a\u0000b',
      'invoice‮fdp.exe',
      'a⁦b',
      // 決まりの形でないもの（Markdown の行き帰りで変わる。レビュー TD-2 の (1)）
      '',
      '   ',
      ' a',
      'a ',
      'a  b',
      'a b',
      'a b',
      1,
      {},
    ])
      expect(checkAttribute('file', 'name', bad)?.reason).toBe('bad_attribute')
  })

  test('名前をそろえる: 1行にし、制御文字と向きを変える字を除き、200 字で切る。空なら null', () => {
    expect(normalizeFileName('  a\n\tb  ')).toBe('a b')
    expect(normalizeFileName('invoice‮fdp.exe')).toBe('invoice fdp.exe')
    expect(normalizeFileName('   ')).toBeNull()
    expect(normalizeFileName(3)).toBeNull()
    expect([...normalizeFileName('😀'.repeat(300))!].length).toBe(MAX_FILE_NAME)
    expect(cleanNodeAttrs('file', { attachment: A.toUpperCase(), name: ' x\ny ' })).toEqual({
      attachment: A,
      name: 'x y',
    })
    expect(cleanNodeAttrs('file', { attachment: 'https://e.com', name: '' })).toEqual({ attachment: null, name: null })
  })

  test('貼り付け: 添付を指さないファイルは入れない。指すものは名前をそろえて入れる', () => {
    const schema = getSchema(extensions({ assignIds: false }))
    const pasted = schema.nodes.doc!.create(null, [
      schema.nodes.file!.create({ attachment: null, name: 'x' }),
      schema.nodes.file!.create({ attachment: A, name: 'ok' }),
    ]).content
    const out = cleanPasted(pasted)
    expect(out.childCount).toBe(1)
    expect(out.child(0).attrs).toMatchObject({ attachment: A, name: 'ok' })
  })

  test('Yjs の行き帰り: 属性は ID・名前・ブロックの ID だけ。部屋の検査（validateBody）を通る', () => {
    const doc = new Y.Doc()
    const tab = addTab(doc, 'one')
    const root = tabBody(doc, tab)
    docModel.insert(root, 0, assignIds([file(A, '報告書.pdf')]))
    const block = docModel.blocks(root)[0]!
    expect(block.nodeName).toBe('file')
    expect(Object.keys(block.getAttributes()).sort()).toEqual(['attachment', 'id', 'name'])
    expect(docModel.toNode(block)).toMatchObject({ type: 'file', attrs: { attachment: A, name: '報告書.pdf' } })
    expect(validateBody(root)).toEqual([])
  })
})

describe('参照を拾う', () => {
  test('attachmentRefsOf: 画像とファイルの添付の ID（小文字、重なりなし、文書の順。入れ子の中も）', () => {
    const nodes: DocNode[] = [
      file(A.toUpperCase(), 'a'),
      { type: 'blockquote', content: [{ type: 'image', attrs: { attachment: U } }, file('https://e.com', 'x')] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [para(t('x')), file(A, 'again')] }] },
    ]
    expect(attachmentRefsOf(nodes)).toEqual([A, U])
  })

  test('fileBlocksOf: ファイルのブロックだけ（同じ添付は最初の名前）。画像は入らない', () => {
    const nodes: DocNode[] = [
      { type: 'image', attrs: { attachment: U } },
      file(A, '一つめ'),
      { type: 'blockquote', content: [file(A, '二つめ'), file(U, null), file(U, 'b'), file('x', 'bad')] },
    ]
    expect(fileBlocksOf(nodes)).toEqual([
      { attachment: A, name: '一つめ' },
      { attachment: U, name: null },
    ])
  })
})

describe('Markdown', () => {
  test('段落の中身が `[名前](attachment:ID)` 1つだけなら、ファイルのブロック（ID は小文字にそろえる）', () => {
    expect(read(`[報告書.pdf](attachment:${A})`)).toMatchObject({
      nodes: [{ type: 'file', attrs: { attachment: A, name: '報告書.pdf' } }],
      notes: [],
    })
    expect(read(`  [x](attachment:${A.toUpperCase()})  `).nodes).toMatchObject([file(A, 'x')])
    expect(read(`[](attachment:${U})`).nodes).toMatchObject([file(U, null)])
    // 名前の書式は落とし、1行の素の文字にする。
    expect(read(`[**太字** \`code\`](attachment:${A})`).nodes).toMatchObject([file(A, '太字 code')])
    // 引用の中・ゆるいリストの項目の中でも（画像と同じ）。
    expect(read(`> [q](attachment:${A})`).nodes[0]?.content?.[0]).toMatchObject({ type: 'file' })
  })

  test('文の中・ほかの文字と並んだもの、形の合わない ID は、名前の文字だけ（断らない）', () => {
    const inline = read(`前 [x **y**](attachment:${A}) 後`)
    expect(inline.nodes).toMatchObject([para(t('前 x y 後'))])
    expect(inline.notes).toEqual(['inline_attachment_file_as_text'])
    const two = read(`[a](attachment:${A}) [b](attachment:${A})`)
    expect(two.nodes).toMatchObject([para(t('a b'))])
    expect(two.counts.inline_attachment_file_as_text).toBe(2)
    expect(read('[a](attachment:zz)').nodes).toMatchObject([para(t('a'))])
    // 断らない（前は危ないリンクとして断っていた）。
    expect(readMarkdown(`前 [x](attachment:${A}) 後`).problems).toEqual([])
    expect(readMarkdown(`前 [x](attachment:${A}) 後`).losses).toEqual([
      { kind: 'inline_attachment_file_as_text', count: 1 },
    ])
  })

  test('題は落として知らせる。画像の書き方は今のまま', () => {
    const titled = read(`[n](attachment:${A} "題")`)
    expect(titled.nodes).toMatchObject([file(A, 'n')])
    expect(titled.notes).toEqual(['file_title_removed'])
    expect(read(`![絵](attachment:${A})`).nodes).toMatchObject([{ type: 'image', attrs: { attachment: A, alt: '絵' } }])
  })

  test('書く: 1行の `[名前](attachment:ID)`。名前なしは `[]`。ID の印つきも同じ', () => {
    expect(serializeMarkdown([file(A, '報告書.pdf')])).toBe(`[報告書.pdf](attachment:${A})`)
    expect(serializeMarkdown([file(A, null)])).toBe(`[](attachment:${A})`)
    expect(serializeMarkdown([file(A, 'a [b] *c*')])).toBe(`[a &#91;b&#93; \\*c\\*](attachment:${A})`)
    expect(toMarkedMarkdown([{ id: 'abcdefghij', node: file(A, 'x') }])).toBe(
      `<!-- b:abcdefghij -->\n[x](attachment:${A})\n`,
    )
    // 添付を指さないもの（決まりの外）は、黙って消さずに名前を書く。
    expect(serializeMarkdown([file('https://e.com', 'x')])).toBe('x')
  })

  test('取り込み（imageAttachment を渡す読み）は変えない: ファイルにせず、前と同じリンクのまま', () => {
    const nodes = parseMarkdown(`[x](attachment:${A})\n\n前 [y](attachment:${A})`, undefined, undefined, {
      imageAttachment: () => null,
    })
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'paragraph'])
    expect(nodes[0]?.content?.[0]?.marks?.[0]).toMatchObject({ type: 'link', attrs: { href: `attachment:${A}` } })
    expect(nodes[1]?.content?.[1]?.marks?.[0]).toMatchObject({ type: 'link', attrs: { href: `attachment:${A}` } })
  })

  test('行き帰りで形が変わらない（名前に Markdown の記号・文字参照・URL に見える字があっても）', () => {
    const names = [
      '報告書.pdf',
      null,
      'a [b] (c) *d* _e_ `f` ~g~ <h> | \\ !',
      '&amp; &#9; https://e.com/x www.e.com a@b.co',
      '# 見出し',
      '1. 番号',
      '- 印',
      '> 引用',
      '$$ 数式',
      '[^1]',
      '@[人](person:u_1)',
      '![x](attachment:0123)',
      'x'.repeat(MAX_FILE_NAME),
    ]
    for (const name of names) {
      const nodes = [file(A, name)]
      const md = serializeMarkdown(nodes)
      const back = read(md)
      expect({ name, back: back.nodes, notes: back.notes }).toEqual({
        name,
        back: normalizeForMarkdown(nodes),
        notes: [],
      })
      expect(markdownLosses(nodes[0]!)).toEqual([])
      expect(serializeMarkdown(back.nodes)).toBe(md)
    }
  })

  test('でたらめな文書（ファイルとほかのブロック）の行き帰り', () => {
    const n = Number(process.env.FUZZ_N ?? 500)
    const failed: { seed: number; why: string; md: string }[] = []
    let files = 0
    const count = (nodes: DocNode[]): number =>
      nodes.reduce((k, x) => k + (x.type === 'file' ? 1 : 0) + count(x.content ?? []), 0)
    for (let seed = 1; seed <= n; seed++) {
      const r = rng(seed * 2246822519)
      const doc = canonical(
        Array.from({ length: 1 + Math.floor(r() * 6) }, () => dropKnownLosses(randomBlock(r, 0, { files: true }))),
      )
      files += count(doc)
      const md = serializeMarkdown(canonical(stripIds(doc)))
      const back = read(md)
      const fail = (why: string) => failed.push({ seed, why, md: md.slice(0, 240) })
      if (JSON.stringify(back.nodes) !== JSON.stringify(normalizeForMarkdown(doc))) fail('not the same')
      if (count(back.nodes) !== count(doc)) fail('file count')
      if (back.notes.length) fail(`notes ${back.notes}`)
      for (const b of doc) if (markdownLosses(b).length) fail(`losses ${markdownLosses(b)}`)
      const md2 = serializeMarkdown(back.nodes)
      if (serializeMarkdown(parseMarkdown(md2)) !== md2) fail('third write differs')
    }
    expect(failed.slice(0, 5)).toEqual([])
    expect(files).toBeGreaterThan(n / 10)
  }, 120_000)
})

describe('文書の表現（TE-1）と一緒に', () => {
  const callout = (...content: DocNode[]): DocNode => ({ type: 'callout', attrs: { kind: 'note' }, content })
  const img = { type: 'image', attrs: { attachment: U, alt: 'a' } }

  test('囲みの中のファイルは、ブロックのまま行き帰りする（囲みの中身は引用と同じ）', () => {
    const doc = [callout(para(t('前')), file(A, '報告書.pdf'))]
    expect(validateNodes(doc)).toEqual([])
    const md = serializeMarkdown(doc)
    expect(md).toBe(`> [!NOTE]\n> 前\n>\n> [報告書.pdf](attachment:${A})`)
    const back = read(md)
    expect(back.notes).toEqual([])
    expect(back.nodes).toEqual(normalizeForMarkdown(doc))
    expect(fileBlocksOf(back.nodes)).toEqual([{ attachment: A, name: '報告書.pdf' }])
  })

  test('表のセルと画像の横並びには、ファイルを置けない（セルは段落と画像だけ、並びは画像だけ）', () => {
    const cellDoc = [
      {
        type: 'table',
        content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [file(A, 'x')] }] }],
      },
    ]
    expect(validateNodes(cellDoc).length).toBeGreaterThan(0)
    expect(
      validateNodes([{ type: 'gallery', attrs: { columns: null }, content: [img, file(A, 'x')] }]).length,
    ).toBeGreaterThan(0)
    // セルの中の `[名前](attachment:ID)` は、名前の文字になる（文の中と同じ）。
    const back = read(`| a |\n| --- |\n| [x.pdf](attachment:${A}) |`)
    expect(back.notes).toEqual(['inline_attachment_file_as_text'])
    expect(fileBlocksOf(back.nodes)).toEqual([])
  })

  test('画像だけの段落は画像（並び）のまま。ファイルのリンクが混ざると、ファイルでも画像でもなく文になる', () => {
    const imgs = read(`![a](attachment:${U}) ![b](attachment:${U})`)
    expect(imgs.nodes[0]?.type).toBe('gallery')
    const mixed = read(`![a](attachment:${U}) [x.pdf](attachment:${A})`)
    expect(mixed.nodes.map((n) => n.type)).toEqual(['paragraph'])
    expect(fileBlocksOf(mixed.nodes)).toEqual([])
  })

  test('でたらめな文書（ファイルと囲み・並び・キャプション・表の中の画像）の行き帰り', () => {
    const n = Number(process.env.FUZZ_N ?? 300)
    const failed: { seed: number; why: string; md: string }[] = []
    for (let seed = 1; seed <= n; seed++) {
      const r = rng(seed * 2246822519 + 7)
      const doc = canonical(
        Array.from({ length: 1 + Math.floor(r() * 5) }, () =>
          dropKnownLosses(randomBlock(r, 0, { files: true, rich: true })),
        ),
      )
      const fail = (why: string, md: string) => failed.push({ seed, why, md: md.slice(0, 300) })
      if (validateNodes(doc).length) {
        fail(`invalid ${JSON.stringify(validateNodes(doc)[0])}`, '')
        continue
      }
      const md = serializeMarkdown(canonical(stripIds(doc)))
      const back = read(md)
      if (JSON.stringify(back.nodes) !== JSON.stringify(normalizeForMarkdown(doc))) fail('not the same', md)
      if (Object.keys(back.counts).length) fail(`notes ${JSON.stringify(back.counts)}`, md)
      const md2 = serializeMarkdown(back.nodes)
      if (serializeMarkdown(parseMarkdown(md2)) !== md2) fail('third write differs', md2)
    }
    expect(failed.slice(0, 3)).toEqual([])
  }, 120_000)
})

describe('古い画面', () => {
  test('ファイルを知らない決まり（版3 の画面）は、Yjs のファイルの節を消す（だから部屋の門が、版3 の画面をつながせない）', () => {
    const doc = new Y.Doc()
    const root = tabBody(doc, addTab(doc, 'one'))
    docModel.insert(root, 0, assignIds([para(t('前')), file(A, 'x'), para(t('後'))]))
    expect(docModel.blocks(root).map((b) => b.nodeName)).toEqual(['paragraph', 'file', 'paragraph'])
    // 版3 の決まり: 今の拡張から file を抜いたもの（版3 の束と同じ節の組）。
    const old = getSchema(extensions({ assignIds: false }).filter((e) => e.name !== 'file'))
    expect(old.nodes.file).toBeUndefined()
    const pm = yXmlFragmentToProseMirrorRootNode(root, old)
    expect(pm.childCount).toBe(2)
    // y-tiptap は、描けない節を Yjs から消す（この消しが部屋へ送られる）。
    expect(docModel.blocks(root).map((b) => b.nodeName)).toEqual(['paragraph', 'paragraph'])
  })

  test('今の決まりは消さない', () => {
    const doc = new Y.Doc()
    const root = tabBody(doc, addTab(doc, 'one'))
    docModel.insert(root, 0, assignIds([file(A, 'x')]))
    const pm = yXmlFragmentToProseMirrorRootNode(root, getSchema(extensions({ assignIds: false })))
    expect(pm.child(0).type.name).toBe('file')
    expect(docModel.blocks(root).map((b) => b.nodeName)).toEqual(['file'])
  })
})

describe('画面のエディター（節の表示は要らない）', () => {
  beforeAll(() => installDom())

  test('ファイルの節は、名前だけの箱で描く（node view なし）。ほかの人が入れたファイルも消さない', () => {
    const doc = new Y.Doc()
    const tabId = addTab(doc, 'one')
    docModel.insert(tabBody(doc, tabId), 0, assignIds([para(t('前')), file(A, '<b>報告書</b>.pdf')]))
    const element = document.createElement('div')
    document.body.appendChild(element)
    const ed = createDocEditor({ element, doc, tabId, label: '本文' })
    try {
      const box = element.querySelector('div.doc-file')
      expect(box?.getAttribute('data-file')).toBe(A)
      expect(box?.textContent).toBe('<b>報告書</b>.pdf')
      expect(box?.querySelector('b')).toBeNull()
      // ほかの人（部屋から届いた更新）がファイルを足しても、画面は消さない。
      const remote = new Y.Doc()
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
      docModel.insert(tabBody(remote, tabId), 0, assignIds([file(U, null)]))
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)))
      expect(ed.content().map((n) => n.type)).toEqual(['file', 'paragraph', 'file'])
      expect(docModel.blocks(tabBody(doc, tabId)).map((b) => b.nodeName)).toEqual(['file', 'paragraph', 'file'])
      expect(editorOf.get(ed)!.state.doc.child(0).attrs).toMatchObject({ attachment: U, name: null })
    } finally {
      ed.destroy()
      element.remove()
    }
  })
})
