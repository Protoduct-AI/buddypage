// 道具の帯と浮く帯（T2a-6）。本物の外枠と本物の文書の画面（エディターは本物の Tiptap）を描き、部屋だけを偽物にする。
// 本物のキー入力・マウス・位置・見た目は e2e/doc-toolbar.spec.ts。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { MAX_DEPTH } from '@app/editor'
import type { DocEditor } from '@app/editor/browser'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { PRODUCT } from '@app/shared'
import { useState } from 'react'
import { setLocale } from '@/i18n'
import { resetFormatBar, setFormatBarOpen } from '@/lib/format-bar'
import { preferencesTicket, resetPreferences, seedPreferences } from '@/lib/preferences'
import { frameServer, unnamedButtons, withRole } from '@/shell/topbar/testing'
import { LARGE_DOC_BLOCKS } from '../editor'
import { bodyField, editors, fakeRooms, renderArtifact, settle } from '../testing'
import { ImageAltPopover } from './image-alt-popover'
import { ImageCaptionPopover } from './image-caption-popover'
import { ImageRowMenu } from './image-row-menu'
import { bringsBubbleBack } from './index'
import { readLinkInput } from './link'
import { placeBubble } from './selection-toolbar'

beforeEach(() => {
  setLocale('ja')
  // 上の帯は既定で閉じる（2026-12-06）。このファイルは帯の中のボタンを確かめるので、開いた形から始める
  // （既定で閉じること・開け閉めは、下の「the format bar」の組）。
  setFormatBarOpen(true)
})
afterEach(() => {
  resetPreferences()
  cleanup()
  resetFormatBar()
  editors.current = null
})

/** テストの中だけ: Tiptap のエディター（編集する欄の DOM に自分を置く）。選んだ範囲を置くために使う。 */
// biome-ignore lint/suspicious/noExplicitAny: テストの中だけ。Tiptap のエディターを直に触る
const tiptap = () => (bodyField() as any).editor

async function select(from: number, to: number) {
  await act(async () => {
    editors.current?.focus()
    tiptap().commands.setTextSelection({ from, to })
  })
  await settle()
}

const toolbar = () => screen.queryByRole('toolbar', { name: '文書の道具' })
const bubble = () => screen.queryByRole('toolbar', { name: '選んだ文字の道具' })

async function openDoc(markdown = '在庫の報告です\n', role: 'owner' | 'editor' = 'owner') {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(role === 'owner' ? {} : { artifact: withRole(role) }), rooms.factory)
  await rooms.last.remoteMarkdown(markdown)
  await rooms.last.connect(role)
  await settle()
  return rooms.last
}

describe('readLinkInput (the editor rule: http, https, mailto, #…)', () => {
  test('accepts what the rule allows; adds https:// or mailto: only to scheme-less input', () => {
    expect(readLinkInput(' https://example.com/a ')).toEqual({ ok: true, href: 'https://example.com/a' })
    expect(readLinkInput('mailto:a@example.com')).toEqual({ ok: true, href: 'mailto:a@example.com' })
    expect(readLinkInput('#見出し')).toEqual({ ok: true, href: '#見出し' })
    expect(readLinkInput('example.com/path?q=1')).toEqual({ ok: true, href: 'https://example.com/path?q=1' })
    expect(readLinkInput('a@example.co.jp')).toEqual({ ok: true, href: 'mailto:a@example.co.jp' })
  })

  test('refuses everything else (never rewrites a scheme it does not allow)', () => {
    expect(readLinkInput('')).toEqual({ ok: false, reason: 'empty' })
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<b>x</b>',
      'vbscript:x',
      'file:///etc/passwd',
      'ftp://example.com',
      'tel:0312345678',
      '/relative/path',
      '//example.com',
      'java\tscript:alert(1)',
      'ただの文字',
      'example',
    ]) {
      expect(readLinkInput(bad)).toEqual({ ok: false, reason: 'unsafe' })
    }
  })
})

describe('placeBubble', () => {
  const view = { width: 1000, height: 800, top: 120 }
  const size = { width: 300, height: 48 }
  test('above the selection when there is room, below when it would go under the toolbar', () => {
    expect(placeBubble({ top: 400, bottom: 420, left: 200, right: 260 }, size, view)).toEqual({ top: 344, left: 200 })
    expect(placeBubble({ top: 150, bottom: 170, left: 200, right: 260 }, size, view)).toEqual({ top: 178, left: 200 })
  })
  test('kept inside the window left and right', () => {
    expect(placeBubble({ top: 400, bottom: 420, left: 900, right: 960 }, size, view).left).toBe(692)
    expect(placeBubble({ top: 400, bottom: 420, left: -20, right: 10 }, size, view).left).toBe(8)
  })
})

describe('who sees the toolbars', () => {
  test('a person who can type sees the toolbar; every button in it has a name', async () => {
    await openDoc()
    const bar = toolbar() as HTMLElement
    expect(bar).toBeTruthy()
    expect(unnamedButtons(bar)).toEqual([])
    const names = within(bar)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent)
    for (const want of [
      '元に戻す',
      'やり直す',
      '太字',
      '斜体',
      '取り消し線',
      'コード',
      '箇条書き',
      '番号つき',
      'チェックリスト',
      'リンク',
      '表',
      '画像',
    ]) {
      expect(names).toContain(want)
    }
    expect(names.some((n) => n?.startsWith('文字のスタイル。今は 本文'))).toBe(true)
    // 絵だけのボタンは、乗せたときの名前も同じ（SPEC v04 4.2 の決まり2）。
    const bold = within(bar).getByRole('button', { name: '太字' })
    expect(bold.getAttribute('title')).toBe('太字')
    // 「AI に頼む」は、まだ出さない（決まり5）。画像は T2a-7 で入った。
    expect(within(bar).queryByRole('button', { name: /AI/ }) === null).toBe(true)
  })

  test('a viewer sees no toolbar and no selection toolbar', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.remoteMarkdown('読むだけの文書です\n')
    await rooms.last.connect('viewer')
    await settle()
    expect(bodyField()).toBeTruthy()
    expect(toolbar() === null).toBe(true)
    await select(1, 4)
    expect(bubble() === null).toBe(true)
  })

  // T2a-8: コメントの人は書式を変えられないが、選んだ文字にコメントできる（コメントだけの浮く帯）。
  test('a commenter sees no toolbar, and the selection toolbar has only the comment button', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('commenter') }), rooms.factory)
    await rooms.last.remoteMarkdown('読むだけの文書です\n')
    await rooms.last.connect('commenter')
    await settle()
    expect(toolbar() === null).toBe(true)
    await select(1, 4)
    const bar = bubble() as HTMLElement
    expect(bar).toBeTruthy()
    expect(
      within(bar)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['コメント'])
    await act(async () => {
      fireEvent.click(within(bar).getByRole('button', { name: /コメント/ }))
    })
    await settle()
    expect(screen.getByRole('textbox', { name: '選んだ文字へのコメント' })).toBeTruthy()
    expect(rooms.last.text).toBe('読むだけの文書です')
  })

  // T2b-4: 読むだけの欄の C（1文字のキー）。設定で切ると効かない。打てる人の C は字（ここでは何もしない）。
  test('a commenter presses C on a selection to start a comment; with single keys off, C does nothing', async () => {
    const { setSingleKeys } = await import('@/lib/single-keys')
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('commenter') }), rooms.factory)
    await rooms.last.remoteMarkdown('読むだけの文書です\n')
    await rooms.last.connect('commenter')
    await settle()
    await select(1, 4)
    const field = bodyField()
    setSingleKeys(false)
    try {
      await act(async () => {
        fireEvent.keyDown(field, { key: 'c' })
      })
      await settle()
      expect(screen.queryByRole('textbox', { name: '選んだ文字へのコメント' })).toBeNull()
    } finally {
      setSingleKeys(true)
    }
    await act(async () => {
      fireEvent.keyDown(field, { key: 'c', ctrlKey: true })
    })
    await settle()
    expect(screen.queryByRole('textbox', { name: '選んだ文字へのコメント' })).toBeNull()
    await act(async () => {
      fireEvent.keyDown(field, { key: 'c' })
    })
    await settle()
    expect(screen.getByRole('textbox', { name: '選んだ文字へのコメント' })).toBeTruthy()
    expect(screen.getByLabelText('コメントを付けた文字').textContent).toBe('読むだ')
    expect(rooms.last.text).toBe('読むだけの文書です')
  })

  // TF-4: 選んだ直後、浮く帯がまだ描かれていない間に Tab を押しても、帯の「コメント」に届く（焦点が本文の外へ逃げない）。
  // 描き直しは後から来るので、選びを変えた後、描かせずに（act で包まずに）すぐ Tab を送る。
  test('Tab right after selecting, before the selection toolbar is drawn, still lands on its comment button', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('commenter') }), rooms.factory)
    await rooms.last.remoteMarkdown('読むだけの文書です\n')
    await rooms.last.connect('commenter')
    await settle()
    await act(async () => editors.current?.focus())
    await settle()
    const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const before = actEnv.IS_REACT_ACT_ENVIRONMENT
    actEnv.IS_REACT_ACT_ENVIRONMENT = false
    try {
      tiptap().commands.setTextSelection({ from: 1, to: 4 })
      expect(bubble()).toBeNull()
      const tab = fireEvent.keyDown(bodyField(), { key: 'Tab' })
      expect(tab).toBe(false)
      const button = within(bubble() as HTMLElement).getByRole('button', { name: /コメント/ })
      expect(document.activeElement).toBe(button)
    } finally {
      actEnv.IS_REACT_ACT_ENVIRONMENT = before
    }
    await settle()
    // Shift+Tab は戻る向きなので、帯へは移さない（ふつうの動き）。
    await act(async () => editors.current?.focus())
    await settle()
    await act(async () => {
      expect(fireEvent.keyDown(bodyField(), { key: 'Tab', shiftKey: true })).toBe(true)
    })
  })

  // TF-4（レビュー1の気づき）: 帯を出さない人・Esc で隠した後の Tab は、取らない（ふつうの Tab のまま）。
  test('Tab right after selecting is left alone for a viewer, and after Esc hid the selection toolbar', async () => {
    const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const tabBeforeDraw = () => {
      const before = actEnv.IS_REACT_ACT_ENVIRONMENT
      actEnv.IS_REACT_ACT_ENVIRONMENT = false
      try {
        tiptap().commands.setTextSelection({ from: 1, to: 4 })
        return fireEvent.keyDown(bodyField(), { key: 'Tab' })
      } finally {
        actEnv.IS_REACT_ACT_ENVIRONMENT = before
      }
    }
    for (const role of ['viewer', 'commenter'] as const) {
      const rooms = fakeRooms()
      await renderArtifact(frameServer({ artifact: withRole(role) }), rooms.factory)
      await rooms.last.remoteMarkdown('読むだけの文書です\n')
      await rooms.last.connect(role)
      await settle()
      await act(async () => editors.current?.focus())
      await settle()
      if (role === 'commenter') {
        await select(2, 5)
        expect(bubble()).toBeTruthy()
        await act(async () => {
          fireEvent.keyDown(bodyField(), { key: 'Escape' })
        })
        await settle()
        expect(bubble()).toBeNull()
      }
      expect(tabBeforeDraw()).toBe(true)
      expect(document.activeElement).toBe(bodyField())
      await settle()
      cleanup()
      editors.current = null
    }
  })

  // レビュー1: 編集の人が「閲覧する」で読むだけにしている間は、c はコメントにならない（C は役割が読むだけの人だけ）。
  test('an editor reading (閲覧する) who selects text and presses c does not start a comment', async () => {
    await openDoc('本文の文字です\n', 'editor')
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: /編集中|閲覧中/ }), { button: 0, ctrlKey: false })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: /閲覧/ }))
    })
    await settle()
    expect(toolbar()).toBeNull()
    await select(1, 3)
    await act(async () => {
      fireEvent.keyDown(bodyField(), { key: 'c' })
    })
    await settle()
    expect(screen.queryByRole('textbox', { name: '選んだ文字へのコメント' })).toBeNull()
  })

  test('an editor who chose 閲覧する loses the toolbar, and gets it back when switching to edit', async () => {
    await openDoc('本文\n', 'editor')
    expect(toolbar()).toBeTruthy()
    const choose = async (name: RegExp) => {
      await act(async () => {
        fireEvent.pointerDown(screen.getByRole('button', { name: /編集中|閲覧中/ }), { button: 0, ctrlKey: false })
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitemradio', { name }))
      })
      await settle()
    }
    await choose(/閲覧/)
    expect(toolbar()).toBeNull()
    await choose(/編集/)
    expect(toolbar()).toBeTruthy()
  })

  test(`a large document opened read-only shows no toolbar until "編集する"`, async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.remoteMarkdown(Array.from({ length: LARGE_DOC_BLOCKS + 1 }, (_, i) => `段落${i}`).join('\n\n'))
    await rooms.last.connect('owner')
    await settle(50)
    expect(toolbar()).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '編集する' }))
    })
    await settle()
    expect(toolbar()).toBeTruthy()
  }, 30_000)

  test('when the room stops (signed out), the toolbar goes away', async () => {
    const room = await openDoc()
    expect(toolbar()).toBeTruthy()
    await room.setState({ status: 'signed-out', canEdit: false })
    await settle()
    expect(toolbar()).toBeNull()
  })
})

describe('the format bar is closed by default and opens from the top bar (2026-12-06)', () => {
  const toggle = () => screen.queryByRole('button', { name: '書式の道具' })

  test('closed on first open; the top-bar button opens and closes it and is remembered on this device', async () => {
    resetFormatBar()
    await openDoc()
    expect(toolbar()).toBeNull()
    const button = toggle() as HTMLElement
    expect(button).toBeTruthy()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      fireEvent.click(button)
    })
    await settle()
    expect(toolbar()).toBeTruthy()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe('doc-format-bar')
    expect(document.getElementById('doc-format-bar')?.contains(toolbar())).toBe(true)
    expect(localStorage.getItem(`${PRODUCT.key}:format-bar`)).toBe('open')
    await act(async () => {
      fireEvent.click(button)
    })
    await settle()
    expect(toolbar()).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(localStorage.getItem(`${PRODUCT.key}:format-bar`)).toBe('closed')
  })

  test('a viewer gets no format-bar button', async () => {
    resetFormatBar()
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.remoteMarkdown('本文\n')
    await rooms.last.connect('viewer')
    await settle()
    expect(toggle()).toBeNull()
  })

  test('Alt+F10 in the body opens the closed bar and moves into it', async () => {
    resetFormatBar()
    await openDoc()
    await act(async () => {
      editors.current?.focus()
    })
    await act(async () => {
      fireEvent.keyDown(bodyField(), { key: 'F10', altKey: true })
    })
    await settle()
    const bar = toolbar() as HTMLElement
    expect(bar).toBeTruthy()
    expect(bar.contains(document.activeElement)).toBe(true)
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
  })

  test('Ctrl/⌘+K with nothing selected opens the closed bar and its link window', async () => {
    resetFormatBar()
    await openDoc()
    await select(2, 2)
    expect(toolbar()).toBeNull()
    await act(async () => {
      fireEvent.keyDown(bodyField() as HTMLElement, { key: 'k', ctrlKey: true })
    })
    await settle()
    expect(toolbar()).toBeTruthy()
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByLabelText('リンク先（URL）')).toBeTruthy()
  })
})

describe('the toolbar runs editor commands', () => {
  test('bold on selected text: the room gets bold, the button shows pressed', async () => {
    const room = await openDoc()
    await select(1, 3)
    const bold = within(toolbar() as HTMLElement).getByRole('button', { name: '太字' })
    expect(bold.getAttribute('aria-pressed')).toBe('false')
    await act(async () => {
      fireEvent.click(bold)
    })
    await settle()
    expect(JSON.stringify(editors.current?.content())).toContain('"bold"')
    expect(
      within(toolbar() as HTMLElement)
        .getByRole('button', { name: '太字' })
        .getAttribute('aria-pressed'),
    ).toBe('true')
    expect(room.text).toBe('在庫の報告です')
  })

  test('lists, checklist, heading and table go into the document', async () => {
    await openDoc('一行目\n')
    const bar = () => toolbar() as HTMLElement
    const click = async (name: string) => {
      await act(async () => {
        fireEvent.click(within(bar()).getByRole('button', { name }))
      })
      await settle()
    }
    await select(2, 2)
    await click('箇条書き')
    expect(editors.current?.content()[0]?.type).toBe('bulletList')
    await click('番号つき')
    expect(editors.current?.content()[0]?.type).toBe('orderedList')
    await click('チェックリスト')
    expect(editors.current?.content()[0]?.type).toBe('taskList')
    await click('チェックリスト')
    expect(editors.current?.content()[0]?.type).toBe('paragraph')
    // 見出し（文字のスタイルのメニュー）
    await act(async () => {
      fireEvent.pointerDown(within(bar()).getByRole('button', { name: /文字のスタイル/ }), {
        button: 0,
        ctrlKey: false,
      })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: '見出し2' }))
    })
    await settle()
    expect(editors.current?.content()[0]).toMatchObject({ type: 'heading', attrs: { level: 2 } })
    expect(
      within(bar())
        .getByRole('button', { name: /文字のスタイル/ })
        .getAttribute('aria-label'),
    ).toBe('文字のスタイル。今は 見出し2')
    // 表
    await act(async () => {
      fireEvent.pointerDown(within(bar()).getByRole('button', { name: '表' }), { button: 0, ctrlKey: false })
    })
    // 表の外では、行・列の操作は押せない。
    expect(screen.getByRole('menuitem', { name: '下に行を足す' }).getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '表を入れる（3行3列）' }))
    })
    await settle()
    expect(editors.current?.content().some((b) => b.type === 'table')).toBe(true)
    // 表の中では「表を入れる」は押せず、行・列の操作が押せる。
    await act(async () => {
      fireEvent.pointerDown(within(bar()).getByRole('button', { name: '表' }), { button: 0, ctrlKey: false })
    })
    expect(screen.getByRole('menuitem', { name: '表を入れる（3行3列）' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: '下に行を足す' }).getAttribute('aria-disabled')).toBeNull()
  })

  test('undo is not pressable before anything changes; after typing it is, and it undoes', async () => {
    await openDoc('')
    const undo = () => within(toolbar() as HTMLElement).getByRole('button', { name: '元に戻す' })
    expect(undo().getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      editors.current?.focus()
      editors.current?.run({ type: 'insertText', text: '打った' })
    })
    await settle()
    expect(undo().getAttribute('aria-disabled')).toBeNull()
    await act(async () => {
      fireEvent.click(undo())
    })
    await settle()
    expect(bodyField()?.textContent).toBe('')
  })

  test('the depth limit: a refused list explains why (no update the room would refuse)', async () => {
    await openDoc(`${'> '.repeat(30)}深い段落\n`)
    await act(async () => {
      editors.current?.focus()
      tiptap().commands.focus('end')
    })
    await act(async () => {
      fireEvent.click(within(toolbar() as HTMLElement).getByRole('button', { name: '箇条書き' }))
    })
    await settle()
    expect(screen.getByText(`これ以上は深くできません（入れ子は ${MAX_DEPTH} 段まで）。`)).toBeTruthy()
    expect(editors.current?.content()[0]?.type).toBe('blockquote')
  })
})

describe('the selection toolbar', () => {
  test('shows only while text is selected; the comment button opens a draft for the selected text (T2a-8)', async () => {
    const room = await openDoc()
    await select(2, 2)
    expect(bubble() === null).toBe(true)
    await select(1, 3)
    const bar = bubble() as HTMLElement
    expect(bar).toBeTruthy()
    expect(unnamedButtons(bar)).toEqual([])
    const comment = within(bar).getByRole('button', { name: /コメント/ })
    expect(comment.getAttribute('aria-disabled')).toBe(null)
    await act(async () => {
      fireEvent.click(comment)
    })
    await settle()
    // 欄に下書きが出る（付ける文字の写しつき）。本文は変わらない。
    expect(screen.getByLabelText('コメントを付けた文字').textContent).toBe('在庫')
    expect(room.text).toBe('在庫の報告です')
    await select(1, 3)
    await act(async () => {
      fireEvent.click(within(bubble() as HTMLElement).getByRole('button', { name: '斜体' }))
    })
    await settle()
    expect(JSON.stringify(editors.current?.content())).toContain('"italic"')
  })

  test('a link from the selection toolbar: unsafe addresses are refused with the reason; a safe one is set', async () => {
    await openDoc()
    await select(1, 3)
    await act(async () => {
      fireEvent.click(within(bubble() as HTMLElement).getByRole('button', { name: 'リンク' }))
    })
    await settle()
    const field = screen.getByLabelText('リンク先（URL）') as HTMLInputElement
    expect(screen.queryByLabelText('表示する文字')).toBeNull()
    await act(async () => {
      fireEvent.change(field, { target: { value: 'javascript:alert(1)' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'リンクを付ける' }))
    })
    expect(screen.getByRole('alert').textContent).toContain('このリンク先は使えません')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(JSON.stringify(editors.current?.content())).not.toContain('"link"')
    await act(async () => {
      fireEvent.change(field, { target: { value: 'example.com' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'リンクを付ける' }))
    })
    await settle()
    expect(JSON.stringify(editors.current?.content())).toContain('"href":"https://example.com"')
    expect(screen.queryByLabelText('リンク先（URL）')).toBeNull()
  })
})

describe('links from the toolbar', () => {
  test('with no selection, it asks for the text too and inserts linked text; inside a link it edits and removes', async () => {
    await openDoc('参考\n')
    await select(3, 3)
    const linkButton = () => within(toolbar() as HTMLElement).getByRole('button', { name: 'リンク' })
    await act(async () => {
      fireEvent.click(linkButton())
    })
    await settle()
    await act(async () => {
      fireEvent.change(screen.getByLabelText('表示する文字'), { target: { value: '手引き' } })
      fireEvent.change(screen.getByLabelText('リンク先（URL）'), { target: { value: '#手順' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'リンクを付ける' }))
    })
    await settle()
    expect(bodyField()?.textContent).toBe('参考手引き')
    expect(JSON.stringify(editors.current?.content())).toContain('"href":"#手順"')
    // リンクの中にカーソルを置いて開くと、今の行き先が入っていて、外せる。
    await select(4, 4)
    expect(linkButton().getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      fireEvent.click(linkButton())
    })
    await settle()
    expect((screen.getByLabelText('リンク先（URL）') as HTMLInputElement).value).toBe('#手順')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'リンクを外す' }))
    })
    await settle()
    expect(JSON.stringify(editors.current?.content())).not.toContain('"link"')
    expect(bodyField()?.textContent).toBe('参考手引き')
  })
})

describe('review 1', () => {
  test('inside a code block the link button is a not-pressable tag and opens nothing; nothing is inserted', async () => {
    await openDoc('```\ncode\n```\n')
    await select(3, 3)
    const link = within(toolbar() as HTMLElement).getByRole('button', { name: 'リンク' })
    expect(link.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      fireEvent.click(link)
    })
    await settle()
    expect(screen.queryByLabelText('リンク先（URL）')).toBeNull()
    // Ctrl/⌘+K も開かない。
    await act(async () => {
      fireEvent.keyDown(bodyField() as HTMLElement, { key: 'k', ctrlKey: true })
    })
    await settle()
    expect(screen.queryByLabelText('リンク先（URL）')).toBeNull()
    expect(bodyField()?.textContent).toBe('code')
    // コードのかたまりの外へ出れば、また押せる。
    expect(JSON.stringify(editors.current?.content())).not.toContain('"link"')
  })

  test('the selection toolbar hidden with Esc stays hidden when another person types in the same paragraph', async () => {
    const room = await openDoc()
    await select(2, 4)
    expect(bubble()).toBeTruthy()
    await act(async () => {
      fireEvent.keyDown(bodyField() as HTMLElement, { key: 'Escape' })
    })
    await settle()
    // 要素を toBeNull で比べない（落ちたときに Bun が要素を書き出そうとして落ちるため）。
    expect(bubble() === null).toBe(true)
    await room.remoteType(0, 0, 'x')
    await settle()
    expect(bodyField()?.textContent).toBe('x在庫の報告です')
    expect(bubble() === null).toBe(true)
    // その人が本文でキーを押して選び直すと戻る。
    await act(async () => {
      fireEvent.keyDown(bodyField() as HTMLElement, { key: 'ArrowRight', shiftKey: true })
    })
    await select(2, 5)
    expect(bubble() !== null).toBe(true)
  })
})

describe('wave 2 small fixes', () => {
  test('the selection toolbar hidden with Esc stays hidden on copy (Ctrl/⌘+C) and other keys that keep the selection', async () => {
    await openDoc()
    await select(2, 4)
    expect(bubble() !== null).toBe(true)
    const key = async (init: KeyboardEventInit) => {
      await act(async () => {
        fireEvent.keyDown(bodyField() as HTMLElement, init)
      })
      await settle()
    }
    await key({ key: 'Escape' })
    expect(bubble() === null).toBe(true)
    for (const init of [
      { key: 'c', ctrlKey: true },
      { key: 'c', metaKey: true },
      { key: 'Control', ctrlKey: true },
      { key: 'Meta', metaKey: true },
      { key: 'b', ctrlKey: true },
      { key: 'z', metaKey: true },
    ]) {
      await key(init)
      expect(bubble() === null).toBe(true)
    }
    // 選んだ所を動かす Ctrl/⌘ つきのキー（全部を選ぶ）では戻る。
    await key({ key: 'a', metaKey: true })
    expect(bubble() !== null).toBe(true)
  })

  for (const selected of [false, true]) {
    test(`a link window left open while the place turns into one that cannot take links says so, not "the address is bad" (${selected ? 'selected text' : 'caret'})`, async () => {
      await openDoc('在庫の報告です\n\n```\ncode\n```\n')
      if (selected) await select(1, 3)
      else await select(3, 3)
      await act(async () => {
        fireEvent.keyDown(bodyField() as HTMLElement, { key: 'k', ctrlKey: true })
      })
      await settle()
      if (!selected) {
        await act(async () => {
          fireEvent.change(screen.getByLabelText('表示する文字'), { target: { value: '手引き' } })
        })
      }
      await act(async () => {
        fireEvent.change(screen.getByLabelText('リンク先（URL）'), { target: { value: 'https://example.com/' } })
      })
      // 窓を開いたまま、選んだ所がコードのかたまりの中へ動く（ほかの人の編集や、ブラウザーの選び直しで起きうる）。
      const before = bodyField()?.textContent
      await act(async () => {
        const end = tiptap().state.doc.content.size - 2
        tiptap().commands.setTextSelection(selected ? { from: end - 2, to: end } : { from: end, to: end })
      })
      await settle()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'リンクを付ける' }))
      })
      const alert = screen.getByRole('alert').textContent ?? ''
      expect(alert).toBe(
        '今の場所にはリンクを付けられません（コードのかたまりの中など）。付ける場所を選び直してください。',
      )
      expect(alert.includes('このリンク先は使えません')).toBe(false)
      // 入れた値は残り（窓は開いたまま）、本文は変わらない。
      expect((screen.getByLabelText('リンク先（URL）') as HTMLInputElement).value).toBe('https://example.com/')
      expect(bodyField()?.textContent).toBe(before)
      expect(JSON.stringify(editors.current?.content())).not.toContain('"link"')
    })
  }

  test("tool names follow the person's setting (toolbarLabels from /api/me); pictures only by default", async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ preferences: { toolbarLabels: true } }), rooms.factory)
    await rooms.last.remoteMarkdown('在庫の報告です\n')
    await rooms.last.connect('owner')
    await settle()
    const bold = () => within(toolbar() as HTMLElement).getByRole('button', { name: '太字' })
    // 名前の文字が出る（読み上げの名前は、その文字）。
    expect(bold().textContent).toBe('太字')
    // 設定の画面で変えると、開いている文書の帯もすぐ変わる。
    await act(async () => {
      seedPreferences({ toolbarLabels: false }, preferencesTicket())
    })
    await settle()
    expect(bold().textContent).toBe('')
    expect(bold().getAttribute('aria-label')).toBe('太字')
  })

  test('which keys bring the hidden selection toolbar back', () => {
    const k = (key: string, mods: { ctrlKey?: boolean; metaKey?: boolean } = {}) =>
      bringsBubbleBack({ key, ctrlKey: false, metaKey: false, ...mods })
    expect([
      k('c', { ctrlKey: true }),
      k('C', { metaKey: true }),
      k('v', { metaKey: true }),
      k('Escape'),
      k('Shift'),
    ]).toEqual([false, false, false, false, false])
    expect([
      k('a', { ctrlKey: true }),
      k('A', { metaKey: true }),
      k('ArrowRight', { ctrlKey: true }),
      k('End', { metaKey: true }),
      k('ArrowLeft'),
      k('x'),
    ]).toEqual([true, true, true, true, true, true])
  })
})

describe('the image button (T2a-7)', () => {
  test('a person who can type sees 画像; pressing it opens the file picker that accepts only the image kinds', async () => {
    await openDoc()
    const button = within(toolbar() as HTMLElement).getByRole('button', { name: '画像' })
    const input = screen.getByTestId('doc-image-input') as HTMLInputElement
    expect(input.getAttribute('accept')).toBe('image/png,image/jpeg,image/gif,image/webp,image/avif')
    expect(input.multiple).toBe(true)
    let opened = 0
    input.addEventListener('click', () => opened++)
    fireEvent.click(button)
    expect(opened).toBe(1)
    expect(unnamedButtons(toolbar() as HTMLElement)).toEqual([])
  })

  test('a viewer has no toolbar and no picker', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.remoteMarkdown('読むだけ\n')
    await rooms.last.connect('viewer')
    await settle()
    expect(toolbar() === null).toBe(true)
    expect(screen.queryByTestId('doc-image-input') === null).toBe(true)
  })
})

/** 代替の文字の窓を、開いた形で置く（T2b-5）。 */
function AltHost({ editor }: { editor: DocEditor }) {
  const [open, setOpen] = useState(true)
  return <ImageAltPopover editor={editor} open={open} onOpenChange={setOpen} />
}

describe('the alt text of a selected image, and the image list button (T2b-5)', () => {
  const IMG = '0123456789abcdef0123456789abcdef'

  test('the alt text window starts from the selected image’s alt, saves through setImageAlt, and refuses when the image is no longer selected', async () => {
    const runs: unknown[] = []
    let selected: { attachment: string; alt: string | null } | null = { attachment: IMG, alt: '古い説明' }
    const fake = {
      selectedImage: () => selected,
      run: (command: unknown) => {
        runs.push(command)
        return selected !== null
      },
      focus: () => {},
    } as unknown as DocEditor
    render(<AltHost editor={fake} />)
    const input = (await screen.findByTestId('image-alt-input')) as HTMLInputElement
    expect(input.value).toBe('古い説明')
    expect(input.getAttribute('maxlength')).toBe('1000')
    expect(screen.getByLabelText('画像の代替の文字', { selector: 'input' })).toBe(input)
    fireEvent.change(input, { target: { value: '売上の推移のグラフ' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await settle()
    expect(runs).toEqual([{ type: 'setImageAlt', alt: '売上の推移のグラフ' }])
    expect(screen.queryByTestId('image-alt-popover')).toBeNull()
    // もう一度開いて、選びが外れた後に保存しようとすると、何も変えずに理由を出す。
    cleanup()
    render(<AltHost editor={fake} />)
    selected = null
    const again = (await screen.findByTestId('image-alt-input')) as HTMLInputElement
    fireEvent.submit(again.closest('form') as HTMLFormElement)
    expect((await screen.findByRole('alert')).textContent).toContain('画像を選び直して')
    expect(runs.length).toBe(1)
  })

  test('a person who can type sees 画像の一覧 next to 画像', async () => {
    await openDoc()
    const bar = toolbar() as HTMLElement
    expect(within(bar).getByRole('button', { name: '画像の一覧' }).getAttribute('aria-haspopup')).toBe('dialog')
  })
})

describe('callouts from the toolbar (TE-3, SPEC_doc_rich_v01 4.1)', () => {
  const bar = () => toolbar() as HTMLElement
  const openMenu = async () => {
    await act(async () => {
      fireEvent.pointerDown(within(bar()).getByRole('button', { name: '囲み' }), { button: 0, ctrlKey: false })
    })
  }
  const types = () => editors.current?.content().map((b) => b.type)

  test('the five kinds, make it a quote, take it away: all from one menu, by name', async () => {
    await openDoc('在庫の報告です\n')
    await select(2, 2)
    await openMenu()
    const kinds = screen.getAllByRole('menuitemradio').map((i) => i.textContent)
    expect(kinds).toEqual(['メモ', 'ヒント', '重要', '警告', '注意'])
    expect(screen.getByRole('menuitem', { name: '囲みを外す' }).getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: '警告' }))
    })
    await settle()
    expect(types()).toEqual(['callout'])
    expect(editors.current?.content()[0]?.attrs?.kind).toBe('warning')
    expect(within(bar()).getByRole('button', { name: '囲み' }).getAttribute('aria-pressed')).toBe('true')
    await openMenu()
    expect(screen.getByRole('menuitemradio', { name: '警告' }).getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '引用にする' }))
    })
    await settle()
    expect(types()).toEqual(['blockquote'])
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: 'メモ' }))
    })
    await settle()
    expect(types()).toEqual(['callout'])
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '囲みを外す' }))
    })
    await settle()
    expect(types()).toEqual(['paragraph'])
    expect(unnamedButtons(bar())).toEqual([])
  })

  test('in a table cell the more menu offers 画像の並び but it cannot be pressed (a row would only stack)', async () => {
    const openMore = async () => {
      await act(async () => {
        fireEvent.pointerDown(within(bar()).getByRole('button', { name: /そのほかの道具/ }), { button: 0, ctrlKey: false })
      })
    }
    await openDoc('本文\n')
    await select(2, 2)
    await openMore()
    expect(screen.getByRole('menuitem', { name: '画像の並び' }).getAttribute('aria-disabled')).toBeNull()
    cleanup()
    await openDoc('| a | b |\n| - | - |\n| c | d |\n')
    await select(4, 4)
    expect(editors.current?.isActive({ type: 'table' })).toBe(true)
    await openMore()
    expect(screen.getByRole('menuitem', { name: '画像の並び' }).getAttribute('aria-disabled')).toBe('true')
  })

  test('pressing the head of a callout opens the same menu with its kind chosen', async () => {
    await openDoc('> [!TIP]\n> 中身\n')
    const head = document.querySelector('.doc-callout-head') as HTMLElement
    expect(head.textContent).toBe('ヒント')
    await act(async () => {
      head.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
    })
    await settle()
    expect(screen.getByTestId('callout-menu')).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: 'ヒント' }).getAttribute('aria-checked')).toBe('true')
  })

  test('an old quote starting with [!NOTE] has a button that turns it into a note callout', async () => {
    await openDoc('> \\[!NOTE] 古い形の注意書き\n')
    expect(types()).toEqual(['blockquote'])
    const button = screen.getByRole('button', { name: 'メモの囲みに変える' })
    await act(async () => {
      fireEvent.click(button)
    })
    await settle()
    expect(types()).toEqual(['callout'])
    expect(editors.current?.content()[0]?.content?.[0]?.content?.[0]?.text).toBe('古い形の注意書き')
    expect(screen.queryByRole('button', { name: 'メモの囲みに変える' })).toBeNull()
  })
})

/** キャプションの窓を、開いた形で置く（TE-3）。 */
function CaptionHost({ editor }: { editor: DocEditor }) {
  const [open, setOpen] = useState(true)
  return <ImageCaptionPopover editor={editor} open={open} onOpenChange={setOpen} />
}

/** 並びのメニューを、開いた形で置く（TE-3）。 */
function RowHost({ editor, onImage }: { editor: DocEditor; onImage?: () => void }) {
  const [open, setOpen] = useState(true)
  return <ImageRowMenu editor={editor} open={open} onOpenChange={setOpen} onImage={onImage} />
}

describe('captions and image rows on a selected image (TE-3, SPEC_doc_rich_v01 4.2, 4.3)', () => {
  const IMG = '0123456789abcdef0123456789abcdef'
  const fakeEditor = (selected: Record<string, unknown> | null, runs: unknown[], can = true) =>
    ({
      selectedImage: () => selected,
      run: (command: unknown) => {
        runs.push(command)
        return selected !== null
      },
      can: () => can,
      focus: () => {},
    }) as unknown as DocEditor

  test('the caption window saves through setImageCaption, keeps 500 characters, and suggests alt text when there is none', async () => {
    const runs: unknown[] = []
    const fake = fakeEditor({ block: 'img-1', attachment: IMG, alt: null, caption: '前の説明', gallery: null }, runs)
    render(<CaptionHost editor={fake} />)
    const input = (await screen.findByTestId('image-caption-input')) as HTMLInputElement
    expect(input.value).toBe('前の説明')
    expect(input.getAttribute('maxlength')).toBe('500')
    expect(screen.getByLabelText('画像のキャプション', { selector: 'input' })).toBe(input)
    expect(screen.getByTestId('image-caption-alt-hint').textContent).toContain('代替の文字も書くと')
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.queryByTestId('image-caption-alt-hint')).toBeNull()
    fireEvent.change(input, { target: { value: '売上の推移' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await settle()
    expect(runs).toEqual([{ type: 'setImageCaption', caption: '売上の推移' }])
    expect(screen.queryByTestId('image-caption-popover')).toBeNull()
  })

  test('the caption window does not write to another image chosen while it was open', async () => {
    const runs: unknown[] = []
    const selected: Record<string, unknown> = {
      block: 'img-1',
      attachment: IMG,
      alt: 'a',
      caption: null,
      gallery: null,
    }
    render(<CaptionHost editor={fakeEditor(selected, runs)} />)
    const input = (await screen.findByTestId('image-caption-input')) as HTMLInputElement
    selected.block = 'img-2'
    fireEvent.change(input, { target: { value: '別の画像' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await settle()
    expect(runs).toEqual([])
    expect(screen.getByRole('alert').textContent).toBeTruthy()
  })

  test('the caption window refuses an image without an ID (it cannot tell whether it is still the same image)', async () => {
    const runs: unknown[] = []
    render(<CaptionHost editor={fakeEditor({ attachment: IMG, alt: 'a', caption: null, gallery: null }, runs)} />)
    const input = (await screen.findByTestId('image-caption-input')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '説明' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await settle()
    expect(runs).toEqual([])
    expect(screen.getByRole('alert').textContent).toBeTruthy()
  })

  test('with alt text there is no suggestion', async () => {
    const fake = fakeEditor({ attachment: IMG, alt: 'グラフ', caption: '説明', gallery: null }, [])
    render(<CaptionHost editor={fake} />)
    await screen.findByTestId('image-caption-input')
    expect(screen.queryByTestId('image-caption-alt-hint')).toBeNull()
  })

  test('an image outside a row offers only "put next to the following image"', async () => {
    const runs: unknown[] = []
    render(<RowHost editor={fakeEditor({ attachment: IMG, alt: null, caption: null, gallery: null }, runs)} />)
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent)
    expect(items).toEqual(['次の画像と並べる'])
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '次の画像と並べる' }))
    })
    expect(runs).toEqual([{ type: 'joinGallery' }])
  })

  test('an image in a row: its place, add, earlier, later, columns (auto, 2 to 6) and split, all as menu items', async () => {
    const runs: unknown[] = []
    let added = 0
    render(
      <RowHost
        editor={fakeEditor(
          { attachment: IMG, alt: null, caption: null, gallery: { index: 1, count: 3, columns: 3 } },
          runs,
        )}
        onImage={() => added++}
      />,
    )
    await screen.findByTestId('image-row-menu')
    expect(screen.getByText('3 枚のうち 2 枚め')).toBeTruthy()
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      '画像を足す',
      '前へ',
      '後ろへ',
      '並びをほどく',
    ])
    expect(screen.getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual([
      '自動',
      '2 列',
      '3 列',
      '4 列',
      '5 列',
      '6 列',
    ])
    expect(screen.getByRole('menuitemradio', { name: '3 列' }).getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '後ろへ' }))
    })
    expect(runs).toEqual([{ type: 'moveInGallery', dir: 1 }])
    cleanup()
    render(
      <RowHost
        editor={fakeEditor(
          { attachment: IMG, alt: null, caption: null, gallery: { index: 1, count: 3, columns: 3 } },
          runs,
        )}
        onImage={() => added++}
      />,
    )
    await screen.findByTestId('image-row-menu')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: '自動' }))
    })
    expect(runs.at(-1)).toEqual({ type: 'galleryColumns', columns: null })
    cleanup()
    render(
      <RowHost
        editor={fakeEditor(
          { attachment: IMG, alt: null, caption: null, gallery: { index: 0, count: 2, columns: null } },
          runs,
        )}
        onImage={() => added++}
      />,
    )
    await screen.findByTestId('image-row-menu')
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: '画像を足す' }))
      await new Promise((r) => setTimeout(r, 5))
    })
    expect(added).toBe(1)
  })
})
