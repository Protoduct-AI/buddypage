// 文書の画面（T1-9 → T2a-5 でエディターに替えた）。SPEC 4.1、6.2、T1-4b の画面の状態、SPEC v05 の T2a-5。
// 本物の外枠（上の帯）と本物の文書の画面（エディターは本物の Tiptap）を描き、部屋だけを偽物にする（testing.tsx）。
// 打つのは、エディターの取引（insertText）で行う。本物のキー入力・日本語入力は e2e（doc-editor・doc-ime）。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { DOC_EDITOR_RULES, LIMITS } from '@app/shared'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, info, ME, unnamedButtons, withRole } from '@/shell/topbar/testing'
import { LARGE_DOC_BLOCKS } from './editor'
import { bodyField, editors, fakeRooms, isEditable, renderArtifact, settle, typeText } from './testing'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  editors.current = null
})

describe('loading and connection', () => {
  test('shows "読み込み中" until the room is connected, then the editor, its prompt and 保存済み', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    expect(rooms.last.artifactId).toBe('d1')
    expect(rooms.last.options.rulesVersion).toBe(DOC_EDITOR_RULES)
    expect(screen.getByRole('heading', { level: 1, name: '在庫しらべの報告' })).toBeTruthy()
    expect(screen.getByText('読み込み中…')).toBeTruthy()
    expect(bodyField()).toBeNull()
    expect(screen.queryByText('保存済み')).toBeNull()

    await rooms.last.connect('owner')
    expect(screen.queryByText('読み込み中…')).toBeNull()
    const field = bodyField()
    expect(field).toBeTruthy()
    expect(isEditable()).toBe(true)
    expect(field?.getAttribute('aria-multiline')).toBe('true')
    expect(screen.getByText('ここから書きます。')).toBeTruthy()
    expect(screen.getByText('保存済み')).toBeTruthy()
  })

  test('the content already in the room shows up, as headings, lists, tables and links', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.remoteMarkdown(
      '# 見出し\n\n前から書いてあった文\n\n- 項目\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n[外へ](https://example.com)\n',
    )
    await rooms.last.connect('editor')
    const field = bodyField() as HTMLElement
    expect(field.querySelector('h1')?.textContent).toBe('見出し')
    expect(field.querySelector('ul li')?.textContent).toBe('項目')
    expect(field.querySelectorAll('table td').length).toBe(2)
    const link = field.querySelector('a') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('https://example.com')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(screen.queryByText('ここから書きます。')).toBeNull()
  })
})

describe('typing and the shared text', () => {
  test('what I type goes into the shared document; what others type shows up; my next keys stay where I was', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('editor')
    expect(await typeText('こんにちは')).toBe(true)
    expect(room.text).toBe('こんにちは')
    await room.remoteType(0, 0, 'やあ、')
    expect(bodyField()?.textContent).toBe('やあ、こんにちは')
    // 自分のカーソルは「こんにちは」の後ろのまま（相手の分だけずれる。@app/editor の keepCaret）。
    await typeText('！', 'keep')
    expect(room.text).toBe('やあ、こんにちは！')
  })

  test('an emoji (a surrogate pair) is kept whole', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('editor')
    await typeText('a😀b')
    expect(rooms.last.text).toBe('a😀b')
  })

  test('a change larger than one message is refused before it is sent, with the reason; a small one goes in again', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('editor')
    await typeText('ok')
    await typeText('x'.repeat(LIMITS.messageBytes))
    expect(rooms.last.text).toBe('ok')
    expect(screen.getByRole('alert').textContent).toContain('大きすぎて入れられません')
    await typeText('!', 'keep')
    expect(rooms.last.text).toBe('ok!')
    expect(screen.queryByText(/大きすぎて入れられません/)).toBeNull()
  })

  test('the reason stays while nothing of mine changes (comment marks redrawn, a peer types); it goes when I type (TF-8)', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('editor')
    await typeText('ok')
    await typeText('x'.repeat(LIMITS.messageBytes))
    expect(screen.getByRole('alert').textContent).toContain('大きすぎて入れられません')
    // 中身の変わらない取引（コメントの印の描き直し。前はこれで理由が消えていた）。
    await act(async () => editors.current?.setCommentMarks([]))
    await settle()
    expect(screen.getByRole('alert').textContent).toContain('大きすぎて入れられません')
    // 相手の変更でも消さない（自分が次に打つまで）。
    await rooms.last.remoteType(0, 0, 'やあ')
    expect(screen.getByRole('alert').textContent).toContain('大きすぎて入れられません')
    await typeText('!', 'keep')
    expect(screen.queryByText(/大きすぎて入れられません/)).toBeNull()
  })

  test('the reason also goes when I undo (TF-8 review)', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('editor')
    await typeText('ok')
    await typeText('x'.repeat(LIMITS.messageBytes))
    expect(screen.getByRole('alert').textContent).toContain('大きすぎて入れられません')
    let undone = false
    await act(async () => {
      undone = editors.current?.run({ type: 'undo' }) ?? false
    })
    await settle()
    expect(undone).toBe(true)
    expect(rooms.last.text).toBe('')
    expect(screen.queryByText(/大きすぎて入れられません/)).toBeNull()
  })
})

describe('who can type', () => {
  for (const role of ['viewer', 'commenter'] as const) {
    test(`a ${role} reads only: the editor is not editable and typing changes nothing`, async () => {
      const rooms = fakeRooms()
      await renderArtifact(frameServer({ artifact: withRole(role) }), rooms.factory)
      await rooms.last.remoteMarkdown('本文')
      await rooms.last.connect(role)
      expect(isEditable()).toBe(false)
      expect(await typeText('書きかえる')).toBe(false)
      expect(rooms.last.text).toBe('本文')
      expect(bodyField()?.textContent).toBe('本文')
      expect(screen.getByText('読むだけ')).toBeTruthy()
      expect(screen.queryByText('保存済み')).toBeNull()
    })
  }

  test('a read-only person sees an empty-document line instead of the writing prompt', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.connect('viewer')
    expect(screen.getByText('まだ何も書かれていません。')).toBeTruthy()
    expect(screen.queryByText('ここから書きます。')).toBeNull()
  })

  test('an editor who chose 閲覧する cannot type until they switch back', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('editor') }), rooms.factory)
    await rooms.last.connect('editor')
    expect(isEditable()).toBe(true)
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: /編集中/ }), { button: 0, ctrlKey: false })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitemradio', { name: /閲覧/ }))
    })
    await settle()
    expect(isEditable()).toBe(false)
    expect(await typeText('x')).toBe(false)
  })

  test('the room says an editor cannot write (editing paused): read-only, with the reason', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('editor') }), rooms.factory)
    await rooms.last.connect('editor', false)
    expect(isEditable()).toBe(false)
    expect(screen.getByText('今は編集できません。管理者が直すまで、読むだけです。')).toBeTruthy()
  })

  test('when the room says the role changed, the frame reads the artifact again', async () => {
    const rooms = fakeRooms()
    const server = frameServer({ artifact: withRole('editor') })
    await renderArtifact(server, rooms.factory)
    const reads = () => server.calls.filter((c) => c.method === 'GET' && c.path === '/api/artifacts/d1').length
    const before = reads()
    server.store.artifact = withRole('viewer')
    await rooms.last.connect('viewer')
    await act(async () => {})
    expect(reads()).toBe(before + 1)
    expect(isEditable()).toBe(false)
  })
})

describe('the title', () => {
  test('a title change from the room shows in the top bar and the heading', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('editor') }), rooms.factory)
    await rooms.last.connect('editor')
    await rooms.last.title('11月の在庫しらべ', 9)
    expect(screen.getByRole('heading', { level: 1, name: '11月の在庫しらべ' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /11月の在庫しらべ/ })).toBeTruthy()
    expect(document.title).toContain('11月の在庫しらべ')
  })

  test('an empty title shows 無題の文書', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: info({ title: '' }) }), rooms.factory)
    expect(screen.getByRole('heading', { level: 1, name: '無題の文書' })).toBeTruthy()
  })
})

describe('cursors and names', () => {
  const cursors = () =>
    Array.from(document.querySelectorAll('.doc-caret')).map((m) => [
      m.getAttribute('data-cursor'),
      m.getAttribute('data-kind'),
      m.textContent,
    ])

  test("others' cursors carry the name the room put in user.name; no name or an email-like name shows 利用者", async () => {
    const rooms = fakeRooms()
    const server = frameServer()
    await renderArtifact(server, rooms.factory)
    const room = rooms.last
    await room.remoteMarkdown('あいうえお')
    await room.connect('owner')
    // 部屋が user を入れた後の形。user の外に書かれた名前（name）は使わない。
    await room.peer(101, {
      user: { id: 'u-haruka', name: 'はるか' },
      name: 'なりすまし',
      cursor: { anchor: room.position(0, 2), head: room.position(0, 2) },
    })
    await room.peer(102, {
      user: { id: 'u-mail', name: 'mail@example.com' },
      cursor: { anchor: room.position(0, 4), head: room.position(0, 4) },
    })
    await room.peer(103, {
      user: { id: 'u-stranger' },
      cursor: { anchor: room.position(0, 5), head: room.position(0, 5) },
    })
    expect(cursors().sort()).toEqual([
      ['u-haruka', 'person', 'はるか'],
      ['u-mail', 'person', '利用者'],
      ['u-stranger', 'person', '利用者'],
    ])
    expect(document.body.textContent).not.toContain('なりすまし')
    expect(document.body.textContent).not.toContain('mail@example.com')
    expect(screen.getByRole('img', { name: '開いている人: はるか、利用者、利用者' })).toBeTruthy()
    // カーソルの札は飾り（読み上げは上の帯）で、その字の位置に入る（「あい|うえお」）。
    const haruka = document.querySelector('[data-cursor="u-haruka"]') as HTMLElement
    expect(haruka.getAttribute('aria-hidden')).toBe('true')
    expect(haruka.previousSibling?.textContent).toBe('あい')
    expect(server.calls.some((c) => c.path.endsWith('/shares'))).toBe(false)
  })

  test('an agent (user.kind = agent, put in by the room) is marked as an agent, with its selection colored', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.remoteMarkdown('エージェントが選んだ範囲')
    await room.connect('owner')
    await room.peer(501, {
      user: { id: 'agent-1', name: '下書き係', kind: 'agent' },
      cursor: { anchor: room.position(0, 0), head: room.position(0, 6) },
    })
    expect(cursors()).toEqual([['agent-1', 'agent', '下書き係（エージェント）']])
    const selection = bodyField()?.querySelector('.bg-\\(--color-agent-wash\\)')
    expect(selection?.textContent).toBe('エージェント')
    expect(screen.getByRole('img', { name: /下書き係/ })).toBeTruthy()
  })

  test('a non-owner sees others by the room’s name, and themself is never listed', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('editor') }), rooms.factory)
    const room = rooms.last
    await room.connect('editor')
    await room.peer(201, { user: { id: 'u-other', name: 'はるか' }, cursor: null })
    await room.peer(202, { user: { id: ME.id, name: 'うめ' } })
    expect(screen.getByRole('img', { name: '開いている人: はるか' })).toBeTruthy()
  })

  test('a name the room renames on its recheck replaces the old label', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('owner')
    const at = { anchor: room.position(0, 0), head: room.position(0, 0) }
    await room.peer(601, { user: { id: 'u-haruka', name: 'はるか' }, cursor: at })
    await room.peer(601, { user: { id: 'u-haruka', name: '春香' }, cursor: at })
    expect(document.querySelector('[data-cursor="u-haruka"]')?.textContent).toBe('春香')
    expect(screen.getByRole('img', { name: '開いている人: 春香' })).toBeTruthy()
  })

  test('a malformed cursor from a peer is ignored, not shown and not fatal', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('owner')
    await room.peer(302, { user: 'u-y', cursor: { anchor: room.position(0, 0), head: room.position(0, 0) } })
    await room.peer(303, { user: { id: '' } })
    await room.peer(304, { user: { id: 'u-z' }, cursor: { anchor: { type: { client: 1, clock: 999 } }, head: {} } })
    expect(document.querySelectorAll('.doc-caret[data-cursor="u-y"], .doc-caret[data-cursor=""]')).toHaveLength(0)
    expect(bodyField()).toBeTruthy()
    expect(await typeText('まだ打てる')).toBe(true)
  })
})

describe('room states on screen', () => {
  test('signed-out: asks to sign in again, keeps the text, and "つなぎ直す" reconnects', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('owner')
    await typeText('書きかけ')
    await room.setState({ status: 'signed-out', canEdit: false })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('ログインし直してください')
    expect(bodyField()?.textContent).toBe('書きかけ')
    expect(isEditable()).toBe(false)
    const login = screen.getByRole('link', { name: '別のタブでログインする' })
    expect(login.getAttribute('target')).toBe('_blank')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'つなぎ直す' }))
    })
    expect(room.reconnects).toBe(1)
  })

  test('signed-out before the first connection shows the sign-in message instead of loading forever', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.setState({ status: 'signed-out', canEdit: false })
    expect(screen.getByRole('alert').textContent).toContain('ログインし直してください')
    expect(screen.queryByText('読み込み中…')).toBeNull()
  })

  test('forbidden: says it can no longer be opened and makes the frame read again', async () => {
    const rooms = fakeRooms()
    const server = frameServer()
    await renderArtifact(server, rooms.factory)
    await rooms.last.connect('owner')
    const before = server.calls.filter((c) => c.path === '/api/artifacts/d1').length
    await rooms.last.setState({ status: 'forbidden', canEdit: false })
    await act(async () => {})
    expect(screen.getByRole('alert').textContent).toContain('この文書は、もう開けません')
    expect(server.calls.filter((c) => c.path === '/api/artifacts/d1').length).toBe(before + 1)
  })

  test('too-large and reload-required explain themselves and offer a reload; the text stays on the screen', async () => {
    for (const [status, words] of [
      ['too-large', '大きすぎて保存できません'],
      ['reload-required', '画面が古くなっています'],
    ] as const) {
      const rooms = fakeRooms()
      const { view } = await renderArtifact(frameServer(), rooms.factory)
      await rooms.last.connect('owner')
      await typeText('まだ保存していない')
      await rooms.last.setState({ status, canEdit: false })
      expect(screen.getByRole('alert').textContent).toContain(words)
      expect(screen.getByRole('button', { name: '読み込み直す' })).toBeTruthy()
      expect(isEditable()).toBe(false)
      expect(bodyField()?.textContent).toBe('まだ保存していない')
      view.unmount()
    }
    expect(screen.queryByText(/先に写してください/)).toBeNull()
  })

  test('retrying: the top bar says 再接続中, and an editor keeps typing into the local document', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('owner')
    await room.setState({ status: 'retrying', canEdit: false })
    expect(screen.getByText('再接続中… 書いた分は手元に残しています')).toBeTruthy()
    expect(isEditable()).toBe(true)
    await typeText('つながっていない間に書いた')
    expect(room.text).toBe('つながっていない間に書いた')
  })

  test('a viewer stays read-only while retrying', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.connect('viewer')
    await rooms.last.setState({ status: 'retrying', canEdit: false })
    expect(isEditable()).toBe(false)
  })

  test('completion condition (2): when the room made the screen drop its document, the text only it had is shown, copyable and closable', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('owner')
    await typeText('部屋に届かなかった文')
    await room.replaceDocument({ text: '部屋に届かなかった文', reason: 'rejected' })
    const notice = screen.getByRole('alert', { name: '保存できなかった文字があります' })
    const kept = screen.getByRole('textbox', { name: '保存できなかった文字' }) as HTMLTextAreaElement
    expect(kept.value).toBe('部屋に届かなかった文')
    expect(kept.readOnly).toBe(true)
    // 画面は部屋の中身に戻った（新しい文書）。
    expect(bodyField()?.textContent).toBe('')
    expect(notice.querySelector('button')?.textContent).toBe('写す')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByRole('alert', { name: '保存できなかった文字があります' })).toBeNull()
  })

  test('the text of a refused change is shown as text, never as HTML', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    await rooms.last.replaceDocument({ text: '<img src=x onerror=alert(1)>', reason: 'rejected' })
    expect(document.querySelector('img')).toBeNull()
    expect((screen.getByRole('textbox', { name: '保存できなかった文字' }) as HTMLTextAreaElement).value).toBe(
      '<img src=x onerror=alert(1)>',
    )
  })
})

describe('the old form and large documents', () => {
  test('a document the room keeps in the stage 1 form (rules 1) is shown read-only as plain text, as text', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    room.doc.getText('body').insert(0, '一行目\n<b>二行目</b>')
    await room.connect('owner', false, 1)
    expect(screen.getByText('この文書は、前の形のままです')).toBeTruthy()
    const field = screen.getByRole('textbox', { name: '本文' }) as HTMLTextAreaElement
    expect(field.readOnly).toBe(true)
    expect(field.value).toBe('一行目\n<b>二行目</b>')
    expect(document.querySelector('main b, article b')).toBeNull()
    expect(editors.current).toBeNull()
  })

  test(`more than ${LARGE_DOC_BLOCKS} blocks opens read-only; "編集する" makes it editable`, async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.remoteMarkdown(Array.from({ length: LARGE_DOC_BLOCKS + 1 }, (_, i) => `段落${i}`).join('\n\n'))
    await room.connect('owner')
    await settle(50)
    expect(screen.getByText('大きい文書なので、読むだけで開きました')).toBeTruthy()
    expect(screen.getByText(/Chrome 系のブラウザーでは、打つのが遅くなることがあります/)).toBeTruthy()
    expect(isEditable()).toBe(false)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '編集する' }))
    })
    await settle()
    expect(isEditable()).toBe(true)
    expect(screen.queryByText('大きい文書なので、読むだけで開きました')).toBeNull()
  }, 30_000)

  test('a large document for a viewer opens read-only without the "編集する" button', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.remoteMarkdown(Array.from({ length: LARGE_DOC_BLOCKS + 1 }, (_, i) => `段落${i}`).join('\n\n'))
    await rooms.last.connect('viewer')
    await settle(50)
    expect(screen.queryByRole('button', { name: '編集する' })).toBeNull()
    expect(isEditable()).toBe(false)
  }, 30_000)
})

describe('keyboard and names', () => {
  test('every button and link has a name, and the body is reachable by Tab (no tabindex trap)', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    expect(unnamedButtons()).toEqual([])
    const field = bodyField() as HTMLElement
    expect(field.tabIndex).toBe(0)
    await rooms.last.setState({ status: 'signed-out', canEdit: false })
    expect(unnamedButtons()).toEqual([])
  })
})

describe('wave 2 small fixes: names inside the editor', () => {
  const boxNames = () =>
    Array.from(document.querySelectorAll('[role="textbox"] input[type="checkbox"]')).map((box) =>
      box.getAttribute('aria-label'),
    )

  for (const [locale, expected] of [
    ['ja', ['未完了: 牛乳を買う', '完了: 卵']],
    ['en', ['Not done: 牛乳を買う', 'Done: 卵']],
  ] as const) {
    test(`checklist boxes are named in the screen's language (${locale}), not the editor's English default`, async () => {
      setLocale(locale)
      const rooms = fakeRooms()
      await renderArtifact(frameServer(), rooms.factory)
      await rooms.last.remoteMarkdown('- [ ] 牛乳を買う\n- [x] 卵\n')
      await rooms.last.connect('editor')
      expect(boxNames()).toEqual([...expected])
      expect(boxNames().some((name) => name?.startsWith('Task item'))).toBe(false)
    })
  }
})
