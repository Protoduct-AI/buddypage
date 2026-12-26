// 画像（T2a-7）: 画面のエディターの insertImage、描き方（URL は画面が決める）、貼り付け・落としたファイル。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { createDocEditor, type DocEditorOptions } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { MAX_ALT } from '../src/rules'
import { addTab, tabBody } from '../src/tabs'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const A = '0123456789abcdef0123456789abcdef'

function open(markdown: string, opts: Partial<DocEditorOptions> = {}) {
  const doc = new Y.Doc()
  const tabId = addTab(doc, 'one')
  docModel.insert(tabBody(doc, tabId), 0, assignIds(parseMarkdown(markdown)))
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId, label: '本文', ...opts })
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  return { ed, doc, tabId, element, pm: editorOf.get(ed)! }
}

const images = { src: (id: string) => `/api/artifacts/doc-1/attachments/${id}`, brokenLabel: '画像を読み込めません:' }

describe('insertImage', () => {
  test('puts an image block that points at the attachment ID (lower case), with the alt text cut to MAX_ALT', () => {
    const t = open('段落', { images })
    const long = 'あ'.repeat(MAX_ALT + 10)
    expect(t.ed.run({ type: 'insertImage', attachment: A.toUpperCase(), alt: long })).toBe(true)
    const image = t.ed.content().find((n) => n.type === 'image')
    expect(image?.attrs?.attachment).toBe(A)
    expect([...String(image?.attrs?.alt)].length).toBe(MAX_ALT)
    // 部屋へ行く Yjs の中身も同じ（属性は ID と代替の文字と、ブロックの ID だけ）。
    const block = docModel.blocks(tabBody(t.doc, t.tabId)).find((b) => b.nodeName === 'image')!
    expect(block.getAttribute('attachment')).toBe(A)
    expect(Object.keys(block.getAttributes()).sort()).toEqual(['alt', 'attachment', 'id'])
  })

  test('a selection is never replaced: the image goes after it, and every character stays', () => {
    const t = open('一つめの段落です。\n\n二つめの段落です。', { images })
    // 1つめの段落の字を全部と、2つめの段落の頭までを選ぶ。
    t.pm.commands.setTextSelection({ from: 1, to: 14 })
    expect(t.ed.hasSelection()).toBe(true)
    expect(t.ed.run({ type: 'insertImage', attachment: A, alt: '絵' })).toBe(true)
    const nodes = t.ed.content()
    const text = nodes
      .map((n) => (n.type === 'image' ? '[img]' : (n.content ?? []).map((c) => c.text ?? '').join('')))
      .join('|')
    // 段落を割らず、選んだ範囲の終わりの段落の後ろに入る。
    // 画像が最後なら、後ろに空の段落ができて、カーソルはそこ（次の字で画像を置き換えない）。
    expect(text).toBe('一つめの段落です。|二つめの段落です。|[img]|')
    t.ed.run({ type: 'insertText', text: '続き' })
    expect(t.ed.content().filter((n) => n.type === 'image').length).toBe(1)
    expect(t.ed.content().at(-1)?.content?.[0]?.text).toBe('続き')
  })

  test('on an empty paragraph the image takes its place; inside a table cell it stays in the cell (TE-3)', () => {
    const t = open('前の段落\n\n| a | b |\n| --- | --- |\n| c | d |', { images })
    t.pm.commands.setTextSelection(t.pm.state.doc.content.size - 3)
    expect(t.ed.isActive({ type: 'table' })).toBe(true)
    expect(t.ed.run({ type: 'insertImage', attachment: A })).toBe(true)
    // 表の後ろではなく、カーソルのあるセルの中（字のある段落の後ろ）に入る。
    expect(t.ed.content().map((n) => n.type)).toEqual(['paragraph', 'table'])
    const lastCell = t.ed.content()[1]?.content?.at(-1)?.content?.at(-1)
    expect(lastCell?.content?.map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
    const u = open('段落', { images })
    u.pm.commands.setTextSelection(u.pm.state.doc.content.size)
    u.pm.commands.splitBlock()
    expect(u.ed.run({ type: 'insertImage', attachment: A })).toBe(true)
    expect(u.ed.content().map((n) => n.type)).toEqual(['paragraph', 'image', 'paragraph'])
  })

  test('a selected image is not replaced either (two images in a row)', () => {
    const t = open(`![一](attachment:${A})`, { images })
    t.pm.commands.setNodeSelection(0)
    expect(t.ed.run({ type: 'insertImage', attachment: 'f'.repeat(32), alt: '二' })).toBe(true)
    expect(
      t.ed
        .content()
        .filter((n) => n.type === 'image')
        .map((n) => n.attrs?.alt),
    ).toEqual(['一', '二'])
  })

  test('refuses anything that is not an attachment ID (URLs, javascript:, empty) and changes nothing', () => {
    const t = open('段落', { images })
    for (const bad of ['https://tracker.example/pixel.png', 'javascript:alert(1)', '', 'zz'.repeat(16)]) {
      expect(t.ed.can({ type: 'insertImage', attachment: bad })).toBe(false)
      expect(t.ed.run({ type: 'insertImage', attachment: bad })).toBe(false)
    }
    expect(t.ed.content().some((n) => n.type === 'image')).toBe(false)
  })

  test('a reader cannot insert', () => {
    const t = open('段落', { images, editable: false })
    expect(t.ed.run({ type: 'insertImage', attachment: A })).toBe(false)
    expect(t.ed.content().some((n) => n.type === 'image')).toBe(false)
  })
})

/** 段落の字と画像の代替の文字を、並びどおりに（画像は [代替の文字]）。 */
const order = (ed: { content(): import('../src/types').DocNode[] }) =>
  ed
    .content()
    .map((n) => (n.type === 'image' ? `[${n.attrs?.alt}]` : (n.content ?? []).map((c) => c.text ?? '').join('')))
    .join('|')
const ID = (i: number) => String(i).repeat(32).slice(0, 32)

// 2026-12-06 の不具合: 何枚かまとめて選ぶと、カーソルの所に順番どおりに入らず、1枚おきの段落の後ろに散った。
describe('several images in a row (imageSpot / insertImageAt)', () => {
  test('before the fix: inserting one by one at the moving cursor scatters them after every other paragraph', () => {
    const t = open('一\n\n二\n\n三\n\n四', { images })
    t.pm.commands.setTextSelection(2) // 「一」の後ろ
    for (const i of [1, 2, 3]) expect(t.ed.run({ type: 'insertImage', attachment: ID(i), alt: `絵${i}` })).toBe(true)
    // 今までの insertImage を続けて呼ぶと、こうなる（画面は、もうこの呼び方をしない）。
    expect(order(t.ed)).toBe('一|[絵1]|二|[絵2]|三|[絵3]|四')
  })

  test('all images go together, in the chosen order, right after the paragraph with the cursor', () => {
    const t = open('一\n\n二\n\n三\n\n四', { images })
    t.pm.commands.setTextSelection(2)
    let spot = t.ed.imageSpot()
    expect(spot?.replace).toBe(false)
    for (const i of [1, 2, 3, 4, 5, 6, 7]) {
      spot = t.ed.insertImageAt(spot, ID(i), `絵${i}`)
      expect(spot === null).toBe(false)
    }
    expect(order(t.ed)).toBe('一|[絵1]|[絵2]|[絵3]|[絵4]|[絵5]|[絵6]|[絵7]|二|三|四')
    // カーソルは画像の後ろ（次の段落の頭）。打った字は画像を置き換えない。
    t.ed.run({ type: 'insertText', text: '続き' })
    expect(order(t.ed)).toBe('一|[絵1]|[絵2]|[絵3]|[絵4]|[絵5]|[絵6]|[絵7]|続き二|三|四')
  })

  test('on an empty paragraph the first image takes its place and the rest follow it', () => {
    const t = open('一\n\n二', { images })
    t.pm.commands.setTextSelection(2)
    t.pm.commands.splitBlock()
    let spot = t.ed.imageSpot()
    expect(spot?.replace).toBe(true)
    for (const i of [1, 2, 3]) spot = t.ed.insertImageAt(spot, ID(i), `絵${i}`)
    expect(order(t.ed)).toBe('一|[絵1]|[絵2]|[絵3]|二')
  })

  test('typing elsewhere while uploading neither moves the images nor the typing cursor', () => {
    const t = open('一\n\n二\n\n三', { images })
    t.pm.commands.setTextSelection(2)
    let spot = t.ed.imageSpot()
    spot = t.ed.insertImageAt(spot, ID(1), '絵1')
    // 人が「三」の後ろへ移って打つ。
    t.pm.commands.setTextSelection(t.pm.state.doc.content.size - 1)
    t.ed.run({ type: 'insertText', text: 'あ' })
    spot = t.ed.insertImageAt(spot, ID(2), '絵2')
    t.ed.run({ type: 'insertText', text: 'い' })
    spot = t.ed.insertImageAt(spot, ID(3), '絵3')
    t.ed.run({ type: 'insertText', text: 'う' })
    expect(order(t.ed)).toBe('一|[絵1]|[絵2]|[絵3]|二|三あいう')
  })

  test('typing into the empty paragraph meanwhile: the images go after it instead of replacing it', () => {
    const t = open('一', { images })
    t.pm.commands.setTextSelection(2)
    t.pm.commands.splitBlock()
    let spot = t.ed.imageSpot()
    t.ed.run({ type: 'insertText', text: '書いた' })
    for (const i of [1, 2]) spot = t.ed.insertImageAt(spot, ID(i), `絵${i}`)
    expect(order(t.ed)).toBe('一|書いた|[絵1]|[絵2]|')
  })

  test('a change from someone else (before the spot) does not shift where the images go', () => {
    const t = open('一\n\n二', { images })
    t.pm.commands.setTextSelection(2)
    let spot = t.ed.imageSpot()
    spot = t.ed.insertImageAt(spot, ID(1), '絵1')
    // ほかの人が頭に段落を2つ足す（Yjs から届く変更）。
    docModel.insert(tabBody(t.doc, t.tabId), 0, assignIds(parseMarkdown('割り込み\n\nもう一つ')))
    spot = t.ed.insertImageAt(spot, ID(2), '絵2')
    spot = t.ed.insertImageAt(spot, ID(3), '絵3')
    expect(order(t.ed)).toBe('割り込み|もう一つ|一|[絵1]|[絵2]|[絵3]|二')
  })

  test('a failed one is skipped and the rest close up; a deleted spot falls back to the cursor', () => {
    const t = open('一\n\n二', { images })
    t.pm.commands.setTextSelection(2)
    let spot = t.ed.imageSpot()
    spot = t.ed.insertImageAt(spot, ID(1), '絵1')
    // 形の合わない ID（上げに失敗した1枚の代わり）は入らず、所は変わらない。
    expect(t.ed.insertImageAt(spot, 'not-an-id', '壊れ')).toBe(null)
    spot = t.ed.insertImageAt(spot, ID(3), '絵3')
    expect(order(t.ed)).toBe('一|[絵1]|[絵3]|二')
    // 所のブロックが消えたら、今の選んだ所に入れる。
    const gone = { block: 'x'.repeat(21), replace: false }
    t.pm.commands.setTextSelection(t.pm.state.doc.content.size - 1)
    expect(t.ed.insertImageAt(gone, ID(4), '絵4') === null).toBe(false)
    expect(order(t.ed)).toBe('一|[絵1]|[絵3]|二|[絵4]|')
  })

  test('a reader cannot insert, and a selected image is a spot too', () => {
    const r = open('段落', { images, editable: false })
    expect(r.ed.insertImageAt(r.ed.imageSpot(), ID(1))).toBe(null)
    const t = open(`![一](attachment:${A})\n\n後ろ`, { images })
    t.pm.commands.setNodeSelection(0)
    let spot = t.ed.imageSpot()
    for (const i of [2, 3]) spot = t.ed.insertImageAt(spot, ID(i), `絵${i}`)
    expect(order(t.ed)).toBe('[一]|[絵2]|[絵3]|後ろ')
  })
})

describe('drawing an image', () => {
  test('the URL comes only from the screen’s src(); the document carries no URL', () => {
    const t = open(`![絵](attachment:${A})`, { images })
    const img = t.element.querySelector('figure.doc-image img') as HTMLImageElement
    expect(img === null).toBe(false)
    expect(img.getAttribute('src')).toBe(`/api/artifacts/doc-1/attachments/${A}`)
    expect(img.getAttribute('alt')).toBe('絵')
    expect((t.element.querySelector('figure.doc-image') as HTMLElement).dataset.attachment).toBe(A)
    expect((t.element.querySelector('figure.doc-image') as HTMLElement).getAttribute('contenteditable')).toBe('false')
  })

  test('when src() gives nothing, no image is loaded and the broken label with the alt text shows as text', () => {
    const t = open('段落', { images: { ...images, src: () => null } })
    expect(t.ed.run({ type: 'insertImage', attachment: A, alt: '<b>x</b>' })).toBe(true)
    const figure = t.element.querySelector('figure.doc-image') as HTMLElement
    expect(figure.querySelector('img')!.hasAttribute('src')).toBe(false)
    expect(figure.dataset.state).toBe('broken')
    const caption = figure.querySelector('.doc-image-broken')!
    expect(caption.textContent).toBe('画像を読み込めません: <b>x</b>')
    expect(caption.querySelector('b') === null).toBe(true)
  })

  test('a failed load shows the broken label', () => {
    const t = open(`![絵](attachment:${A})`, { images })
    const img = t.element.querySelector('figure.doc-image img') as HTMLImageElement
    img.dispatchEvent(new Event('error'))
    expect((t.element.querySelector('figure.doc-image') as HTMLElement).dataset.state).toBe('broken')
    expect(t.element.querySelector('.doc-image-broken')!.textContent).toBe('画像を読み込めません: 絵')
  })
})

describe('pasting and dropping files', () => {
  const fileList = (files: File[]) =>
    Object.assign(files, { item: (i: number) => files[i] ?? null }) as unknown as FileList

  test('pasted image files go to onImageFiles (not into the document); other pastes are left alone', () => {
    const got: File[][] = []
    const t = open('段落', { images, onImageFiles: (files) => got.push(files) })
    const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })
    const txt = new File(['x'], 'a.txt', { type: 'text/plain' })
    const handled = t.pm.view.someProp('handlePaste', (f) =>
      f(
        t.pm.view,
        { clipboardData: { files: fileList([png, txt]), getData: () => '' } } as unknown as ClipboardEvent,
        null as never,
      ),
    )
    expect(handled).toBe(true)
    expect(got).toEqual([[png]])
    const textOnly = t.pm.view.someProp('handlePaste', (f) =>
      f(
        t.pm.view,
        { clipboardData: { files: fileList([txt]), getData: () => '' } } as unknown as ClipboardEvent,
        null as never,
      ),
    )
    expect(Boolean(textOnly)).toBe(false)
    expect(t.ed.content().some((n) => n.type === 'image')).toBe(false)
  })

  test('dropped image files go to onImageFiles; dragging inside the document (moved) is left alone', () => {
    const got: File[][] = []
    const t = open('段落', { images, onImageFiles: (files) => got.push(files) })
    const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })
    const drop = (moved: boolean) =>
      t.pm.view.someProp('handleDrop', (f) =>
        f(
          t.pm.view,
          {
            dataTransfer: { files: fileList([png]), getData: () => '' },
            preventDefault() {},
            clientX: 0,
            clientY: 0,
          } as unknown as DragEvent,
          null as never,
          moved,
        ),
      )
    expect(drop(false)).toBe(true)
    expect(got).toEqual([[png]])
    expect(Boolean(drop(true))).toBe(false)
    expect(got.length).toBe(1)
  })

  test('a reader’s paste or drop of an image does nothing', () => {
    const got: File[][] = []
    const t = open('段落', { images, editable: false, onImageFiles: (files) => got.push(files) })
    const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })
    t.pm.view.someProp('handlePaste', (f) =>
      f(
        t.pm.view,
        { clipboardData: { files: fileList([png]), getData: () => '' } } as unknown as ClipboardEvent,
        null as never,
      ),
    )
    t.pm.view.someProp('handleDrop', (f) =>
      f(
        t.pm.view,
        {
          dataTransfer: { files: fileList([png]), getData: () => '' },
          preventDefault() {},
          clientX: 0,
          clientY: 0,
        } as unknown as DragEvent,
        null as never,
        false,
      ),
    )
    expect(got).toEqual([])
  })

  test('pasted HTML with <img src=…> never becomes an image (no URL images in the document)', () => {
    const t = open('段落', { images })
    t.pm.commands.insertContent('<p>前</p><img src="https://tracker.example/pixel.png"><p>後</p>')
    expect(t.ed.content().some((n) => n.type === 'image')).toBe(false)
    expect(t.element.querySelector('img[src^="https://"]') === null).toBe(true)
  })
})

describe('fixing the alt text and taking an image out (T2b-5)', () => {
  test('setImageAlt changes only the selected image’s alt: the document, the Yjs block and the drawn <img> (read aloud)', () => {
    const t = open(`![古い](attachment:${A})\n\n![別](attachment:${'f'.repeat(32)})`, { images })
    expect(t.ed.selectedImage()).toBeNull()
    // 画像を選んでいなければ、何も変えない（別の文書で）。
    const plain = open('段落', { images })
    expect(plain.ed.run({ type: 'setImageAlt', alt: '新しい' })).toBe(false)
    t.pm.commands.setNodeSelection(0)
    expect(t.ed.selectedImage()).toEqual({
      block: expect.any(String),
      attachment: A,
      alt: '古い',
      caption: null,
      gallery: null,
    })
    expect(t.ed.run({ type: 'setImageAlt', alt: '  グラフ: 売上の推移  ' })).toBe(true)
    expect(
      t.ed
        .content()
        .filter((n) => n.type === 'image')
        .map((n) => n.attrs?.alt),
    ).toEqual(['グラフ: 売上の推移', '別'])
    const block = docModel.blocks(tabBody(t.doc, t.tabId)).find((b) => b.nodeName === 'image')!
    expect(block.getAttribute('alt')).toBe('グラフ: 売上の推移')
    const img = t.element.querySelector('figure.doc-image img') as HTMLImageElement
    expect(img.getAttribute('alt')).toBe('グラフ: 売上の推移')
    // 取り消しで戻る。
    expect(t.ed.run({ type: 'undo' })).toBe(true)
    expect(t.ed.content().find((n) => n.type === 'image')?.attrs?.alt).toBe('古い')
  })

  test('the alt text is cut to MAX_ALT; blank removes it; HTML stays text', () => {
    const t = open(`![x](attachment:${A})`, { images })
    t.pm.commands.setNodeSelection(0)
    expect(t.ed.run({ type: 'setImageAlt', alt: 'い'.repeat(MAX_ALT + 5) })).toBe(true)
    t.pm.commands.setNodeSelection(0)
    expect([...String(t.ed.selectedImage()?.alt)].length).toBe(MAX_ALT)
    expect(t.ed.run({ type: 'setImageAlt', alt: '   ' })).toBe(true)
    t.pm.commands.setNodeSelection(0)
    expect(t.ed.selectedImage()?.alt).toBeNull()
    t.pm.commands.setNodeSelection(0)
    expect(t.element.querySelector('figure.doc-image img')!.getAttribute('alt')).toBe('')
    expect(t.ed.run({ type: 'setImageAlt', alt: '<img src=x onerror=alert(1)>' })).toBe(true)
    expect(t.element.querySelectorAll('figure.doc-image img').length).toBe(1)
  })

  test('a broken image’s label follows the new alt text', () => {
    const t = open(`![前](attachment:${A})`, { images: { ...images, src: () => null } })
    t.pm.commands.setNodeSelection(0)
    t.ed.run({ type: 'setImageAlt', alt: '後' })
    expect(t.element.querySelector('.doc-image-broken')!.textContent).toBe('画像を読み込めません: 後')
  })

  test('a reader can see the selected image but cannot change its alt text', () => {
    const t = open(`![見る](attachment:${A})`, { images, editable: false })
    t.pm.commands.setNodeSelection(0)
    expect(t.ed.selectedImage()).toEqual({
      block: expect.any(String),
      attachment: A,
      alt: '見る',
      caption: null,
      gallery: null,
    })
    expect(t.ed.run({ type: 'setImageAlt', alt: '変える' })).toBe(false)
    expect(t.ed.content()[0]?.attrs?.alt).toBe('見る')
  })

  test('removeImages takes out every image of that attachment (and only those); undo brings them back', () => {
    const B = 'f'.repeat(32)
    const t = open(`![a](attachment:${A})\n\n段落\n\n![b](attachment:${B})\n\n![a2](attachment:${A})`, { images })
    expect(t.ed.run({ type: 'removeImages', attachment: A.toUpperCase() })).toBe(true)
    expect(
      t.ed
        .content()
        .filter((n) => n.type === 'image')
        .map((n) => n.attrs?.attachment),
    ).toEqual([B])
    expect(t.ed.run({ type: 'removeImages', attachment: A })).toBe(false)
    expect(t.ed.run({ type: 'removeImages', attachment: 'https://x.example/a.png' })).toBe(false)
    t.ed.run({ type: 'undo' })
    expect(t.ed.content().filter((n) => n.type === 'image').length).toBe(3)
  })
})
