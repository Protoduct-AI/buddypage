// TL-4: スライドの直す画面（index.tsx）。偽の部屋（doc/testing.tsx）と本物の外枠で描く。2人の同時の打鍵・エージェントの
// 書き込み・キーボードだけの操作・読むだけの人は、本物の部屋のブラウザーのテスト（e2e/slides-edit.spec.ts）でも見る。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { parseMarkdown, textOf } from '@app/editor'
import { SLIDES_RULES_TARGET } from '@app/shared'
import { deleteSlide, NOTES_SLOT, readSlides, readSlotNodes, setLayout, setSlotNodes } from '@app/slides'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import * as Y from 'yjs'
import { setLocale } from '@/i18n'
import { fakeRooms, settle } from '@/doc/testing'
import { frameServer, info, unnamedButtons, withRole } from '@/shell/topbar/testing'
import { imageProblemText } from '@/doc/images'
import { slideImageProblemText } from './image-slot'
import { frames, renderSlides, seedDeck, slotEditor, slotEditors } from './testing'

beforeEach(() => setLocale('ja'))
afterEach(() => cleanup())

const slidesInfo = (fields: Parameters<typeof info>[0] = {}) => info({ id: 'l1', kind: 'slides', title: '', ...fields })
const md = (s: string) => parseMarkdown(s)
const rail = () => screen.getByRole('listbox', { name: 'スライドの並び' })
const options = () => within(rail()).getAllByRole('option')
const selectedLabel = () =>
  options()
    .find((o) => o.getAttribute('aria-selected') === 'true')
    ?.getAttribute('aria-label')
const titles = (doc: Y.Doc) => readSlides(doc).map((s) => readSlotNodes(doc, s.id, 'title').map(textOf).join(''))

async function open(role: 'owner' | 'viewer' = 'owner') {
  const rooms = fakeRooms()
  const artifact = role === 'owner' ? slidesInfo() : withRole('viewer', { id: 'l1', kind: 'slides', title: '' })
  await renderSlides(frameServer({ artifact }), rooms.factory)
  const room = rooms.last
  const ids = await seedDeck(room, [
    { layout: 'title', slots: { title: md('表紙の題'), subtitle: md('副題') } },
    { layout: 'content', slots: { title: md('二枚め'), body: md('- 項目') } },
    { layout: 'two_column', slots: { title: md('三枚め'), body: md('左'), body2: md('右') } },
  ])
  await room.connect(role, role === 'owner')
  await frames()
  return { rooms, room, ids }
}

async function key(el: Element, k: string, init: Partial<KeyboardEventInit> = {}) {
  await act(async () => {
    fireEvent.keyDown(el, { key: k, ...init })
  })
  await frames()
}

describe('slides screen', () => {
  test('names the slides rules version, waits for the room, then shows the order and the first slide', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: slidesInfo() }), rooms.factory)
    expect(rooms.last.options.rulesVersion).toBe(SLIDES_RULES_TARGET)
    expect(screen.getByRole('heading', { level: 1, name: '無題のスライド' })).toBeTruthy()
    expect(screen.getByText('スライドを用意しています…')).toBeTruthy()
    await seedDeck(rooms.last, [{ layout: 'title', slots: { title: md('表紙') } }])
    await rooms.last.connect('owner', true)
    await frames()
    expect(options()).toHaveLength(1)
    expect(selectedLabel()).toBe('1 枚め、表紙: 表紙')
    expect(screen.getByRole('textbox', { name: '1 枚めの題' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: '1 枚めの副題' })).toBeTruthy()
    expect(screen.getByRole('toolbar', { name: 'スライドの道具' })).toBeTruthy()
    expect(unnamedButtons()).toEqual([])
  })

  test('arrow keys move between slides; Alt+arrow reorders; Delete deletes and Ctrl+Z brings it back', async () => {
    const { room } = await open()
    const list = rail()
    await key(list, 'ArrowDown')
    expect(selectedLabel()).toBe('2 枚め、題と本文: 二枚め')
    expect(screen.getByRole('textbox', { name: '2 枚めの本文' })).toBeTruthy()
    await key(list, 'ArrowDown', { altKey: true })
    expect(titles(room.doc)).toEqual(['表紙の題', '三枚め', '二枚め'])
    expect(selectedLabel()).toBe('3 枚め、題と本文: 二枚め')
    await key(list, 'Home')
    expect(selectedLabel()).toBe('1 枚め、表紙: 表紙の題')
    await key(list, 'End')
    await key(list, 'Delete')
    expect(titles(room.doc)).toEqual(['表紙の題', '三枚め'])
    expect(selectedLabel()).toBe('2 枚め、2段: 三枚め')
    await key(list, 'z', { ctrlKey: true })
    expect(titles(room.doc)).toEqual(['表紙の題', '三枚め', '二枚め'])
    // 戻ったスライドの中身（本文の箇条書き）も戻る。
    const back = readSlides(room.doc)[2]!
    expect(readSlotNodes(room.doc, back.id, 'body')[0]?.type).toBe('bulletList')
    await key(list, 'd', { ctrlKey: true })
    expect(titles(room.doc)).toEqual(['表紙の題', '三枚め', '二枚め', '二枚め'])
  })

  test('Enter goes into the first field of the slide, and Esc comes back to the order', async () => {
    await open()
    await key(rail(), 'ArrowDown')
    await key(rail(), 'Enter')
    await settle(20)
    const title = screen.getByRole('textbox', { name: '2 枚めの題' })
    expect(document.activeElement).toBe(title)
    await key(title, 'Escape')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('2 枚め、題と本文: 二枚め')
  })

  test('typing in a field writes to that slot only; a remote (agent) write shows in the field', async () => {
    const { room, ids } = await open()
    await key(rail(), 'ArrowDown')
    const ed = slotEditor(ids[1]!, 'title')!
    await act(async () => {
      ed.focus()
      ed.run({ type: 'insertText', text: '（直した）' })
    })
    await frames()
    expect(titles(room.doc)[1]).toContain('（直した）')
    // エージェントの書き込み（部屋から届く）: 本文を書き換える。
    await act(async () => {
      room.doc.transact(() => setSlotNodes(room.doc, ids[1]!, 'body', md('- エージェントの項目')), 'remote')
    })
    await frames()
    expect(screen.getByRole('textbox', { name: '2 枚めの本文' }).textContent).toContain('エージェントの項目')
    // 左の縮めた絵にも出る。
    expect(rail().textContent).toContain('エージェントの項目')
  })

  test('a title field refuses Enter and bold; the body field refuses headings', async () => {
    const { room, ids } = await open()
    const title = slotEditor(ids[0]!, 'title')!
    await act(async () => {
      title.focus()
      expect(title.run({ type: 'bold' })).toBe(false)
      expect(title.run({ type: 'hardBreak' })).toBe(false)
    })
    await key(rail(), 'ArrowDown')
    const body = slotEditor(ids[1]!, 'body')!
    await act(async () => {
      body.focus()
      expect(body.run({ type: 'heading', level: 2 })).toBe(false)
      expect(body.run({ type: 'blockquote' })).toBe(false)
    })
    expect(readSlotNodes(room.doc, ids[1]!, 'body')[0]?.type).toBe('bulletList')
    expect(readSlotNodes(room.doc, ids[0]!, 'title')).toHaveLength(1)
  })

  test('switching to a layout that hides a filled field shows the hidden-field note and mark', async () => {
    const { room, ids } = await open()
    await key(rail(), 'End')
    expect(screen.queryByTestId('slides-hidden')).toBeNull()
    await act(async () => {
      setLayout(room.doc, ids[2]!, 'content')
    })
    await frames()
    expect(screen.getByTestId('slides-hidden').textContent).toContain('本文（右）')
    expect(selectedLabel()).toContain('隠れた欄あり')
    // 空の隠れた欄には出さない。
    await act(async () => {
      setSlotNodes(room.doc, ids[2]!, 'body2', [])
    })
    await frames()
    expect(screen.queryByTestId('slides-hidden')).toBeNull()
  })

  test('from 90% of the character limit, the characters left are shown (counted like the room)', async () => {
    const { room, ids } = await open()
    await key(rail(), 'ArrowDown')
    expect(screen.queryByTestId('slides-chars-left')).toBeNull()
    await act(async () => {
      setSlotNodes(room.doc, ids[1]!, 'body', [
        { type: 'paragraph', content: [{ type: 'text', text: 'あ'.repeat(4600) }] },
      ])
    })
    await frames()
    expect(screen.getByTestId('slides-chars-left').textContent).toBe('本文: 残り 400 字（1つの欄は 5000 字まで）')
  })

  test('someone else deletes the slide I was typing on: my words are shown to copy', async () => {
    const { room, ids } = await open()
    await key(rail(), 'ArrowDown')
    const ed = slotEditor(ids[1]!, 'body')!
    await act(async () => {
      ed.focus()
      ed.run({ type: 'insertText', text: '消される文' })
    })
    // ほかの人の消す（部屋から届いた更新）。
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(room.doc))
    deleteSlide(other, ids[1]!)
    await act(async () => {
      Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(room.doc)), 'remote')
    })
    await frames()
    const alert = screen.getByRole('alert', { name: '消されたスライドに打っていた文があります' })
    expect((within(alert).getByRole('textbox') as HTMLTextAreaElement).value).toContain('消される文')
    expect(titles(room.doc)).toEqual(['表紙の題', '三枚め'])
  })

  // SPEC v07 L13 (4): 日本語入力の後に、自分の分が欄の決まりを越えたので戻した字は、「保存できなかった文字」と同じ知らせで写せる。
  test('my Japanese input that broke the field rules is taken back and shown to copy (the other words stay)', async () => {
    const { room, ids } = await open()
    const ed = slotEditor(ids[0]!, 'title')!
    const dom = document.querySelector('[data-slot="title"] [contenteditable]') as HTMLElement
    await act(async () => {
      ed.focus()
      dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
      // 変換中は、使えない書式（題の太字）でも止めない。その書式で打った字は、確定の後に戻る。
      ed.run({ type: 'bold' })
      ed.run({ type: 'insertText', text: '太い字' })
      dom.dispatchEvent(new CompositionEvent('compositionend', { data: '太い字', bubbles: true }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120))
    })
    await frames()
    const alert = screen.getByRole('alert', { name: '保存できなかった文字があります' })
    expect((within(alert).getByRole('textbox') as HTMLTextAreaElement).value).toBe('太い字')
    expect(alert.textContent).toContain('打つ前の形に戻しました')
    expect(readSlotNodes(room.doc, ids[0]!, 'title').map(textOf).join('')).toBe('表紙の題')
  })

  test('shows who is on which slide (names from the room only)', async () => {
    const { room, ids } = await open()
    await room.peer(41, { user: { id: 'u-haruka', name: 'はるか' }, slide: ids[1] })
    await frames()
    expect(options()[1]?.getAttribute('aria-label')).toContain('はるか がいます')
    await key(rail(), 'ArrowDown')
    expect(screen.getByTestId('slides-peers-here').textContent).toBe('はるか がこのスライドにいます')
    expect(room.awareness.getLocalState()?.slide).toBe(ids[1])
  })

  test('a viewer can move between slides but cannot type, reorder, delete or see the tools', async () => {
    const { room, ids } = await open('viewer')
    expect(screen.queryByRole('toolbar', { name: 'スライドの道具' })).toBeNull()
    const title = screen.getByRole('textbox', { name: '1 枚めの題' })
    expect(title.getAttribute('aria-readonly')).toBe('true')
    expect(slotEditor(ids[0]!, 'title')!.run({ type: 'insertText', text: 'x' })).toBe(false)
    await key(rail(), 'ArrowDown')
    expect(selectedLabel()).toContain('2 枚め')
    await key(rail(), 'ArrowDown', { altKey: true })
    await key(rail(), 'Delete')
    await key(rail(), 'd', { ctrlKey: true })
    expect(titles(room.doc)).toEqual(['表紙の題', '二枚め', '三枚め'])
    expect(screen.getByText('読むだけで開いています。')).toBeTruthy()
  })

  test('speaker notes (TQ-12): a field under the slide that writes to the notes tab, with a hint and the characters left', async () => {
    const { room, ids } = await open()
    const notes = screen.getByRole('textbox', { name: '1 枚めの発表者ノート' })
    // 開いただけでは、空のノートの欄に何も書かない（書くと、開くたびに書きかけができ、版が増える）。
    expect(readSlotNodes(room.doc, ids[0]!, NOTES_SLOT)).toEqual([])
    expect(screen.getByRole('heading', { name: '発表者ノート', level: 2 })).toBeTruthy()
    const hint = document.getElementById(notes.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toBe('ノートは、このデッキを開ける人に見えます。発表の画面と公開リンクには出ません。')
    const ed = slotEditors.get(`${ids[0]}:notes`)
    expect(ed).toBeTruthy()
    await act(async () => {
      ed!.run({ type: 'insertText', text: '話すこと' })
    })
    await frames()
    expect(readSlotNodes(room.doc, ids[0]!, NOTES_SLOT).map(textOf).join('')).toBe('話すこと')
    // 打った段落には ID が付く（ふつうの道）。
    expect(readSlotNodes(room.doc, ids[0]!, NOTES_SLOT)[0]?.attrs?.id).toEqual(expect.any(String))
    // ほかの欄（題・副題）は変わらない。
    expect(titles(room.doc)[0]).toBe('表紙の題')
    expect(screen.queryByTestId('slides-notes-chars-left')).toBeNull()
    await act(async () => {
      setSlotNodes(room.doc, ids[0]!, NOTES_SLOT, [
        { type: 'paragraph', content: [{ type: 'text', text: 'あ'.repeat(4600) }] },
      ])
    })
    await frames()
    expect(screen.getByTestId('slides-notes-chars-left').textContent).toBe('発表者ノート: 残り 400 字（5000 字まで）')
    // 次のスライドへ移ると、そのスライドのノート（空）。
    await key(rail(), 'ArrowDown')
    expect(screen.getByRole('textbox', { name: '2 枚めの発表者ノート' }).textContent).toBe('')
  })

  test('a viewer reads the notes but cannot type; an empty note says so (TQ-12)', async () => {
    const { room, ids } = await open('viewer')
    expect(screen.getByTestId('slides-notes-empty').textContent).toBe('このスライドのノートはありません。')
    await act(async () => {
      setSlotNodes(room.doc, ids[0]!, NOTES_SLOT, [
        { type: 'paragraph', content: [{ type: 'text', text: '読むノート' }] },
      ])
    })
    await frames()
    const notes = screen.getByRole('textbox', { name: '1 枚めの発表者ノート' })
    expect(notes.textContent).toContain('読むノート')
    expect(notes.getAttribute('aria-readonly')).toBe('true')
  })

  test('an empty deck offers to add the first slide', async () => {
    const rooms = fakeRooms()
    await renderSlides(frameServer({ artifact: slidesInfo() }), rooms.factory)
    await rooms.last.connect('owner', true)
    await frames()
    const empty = screen.getByTestId('slides-empty')
    await act(async () => {
      fireEvent.click(within(empty).getByRole('button', { name: 'スライドを足す' }))
    })
    await frames()
    expect(readSlides(rooms.last.doc).map((s) => s.layout)).toEqual(['title'])
    expect(options()).toHaveLength(1)
  })

  // TL-4a: 画像の欄に、上げるボタン。直せる人だけ。
  test('an image slot offers to pick an image to an editor only; a viewer sees the image but no buttons', async () => {
    for (const role of ['owner', 'viewer'] as const) {
      const rooms = fakeRooms()
      const artifact = role === 'owner' ? slidesInfo() : withRole('viewer', { id: 'l1', kind: 'slides', title: '' })
      await renderSlides(frameServer({ artifact }), rooms.factory)
      const ref = 'ab'.repeat(16)
      await seedDeck(rooms.last, [
        {
          layout: 'image_left',
          slots: { title: md('画像'), image: [{ type: 'image', attrs: { attachment: ref, alt: '図' } }] },
        },
      ])
      await rooms.last.connect(role, role === 'owner')
      await frames()
      const slot = screen.getByTestId('slot-image')
      expect(slot.querySelector('img')?.getAttribute('src')).toBe(`/api/artifacts/l1/attachments/${ref}`)
      if (role === 'owner') {
        expect(within(slot).getByRole('button', { name: '画像を替える' })).toBeTruthy()
        expect(within(slot).getByRole('button', { name: '画像を外す' })).toBeTruthy()
        expect(slot.querySelector('input[type="file"]')?.getAttribute('accept')).toContain('image/png')
      } else {
        expect(within(slot).queryAllByRole('button')).toEqual([])
        expect(slot.querySelector('input[type="file"]')).toBeNull()
      }
      cleanup()
    }
  })

  test('upload problems on a deck are worded for a deck', () => {
    expect(slideImageProblemText('tooMany')).toContain('デッキ')
    expect(slideImageProblemText('forbidden')).toContain('デッキ')
    expect(slideImageProblemText('gone')).toContain('デッキ')
    expect(slideImageProblemText('unsupported')).toBe(imageProblemText('unsupported'))
  })
})
