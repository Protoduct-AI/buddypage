// 止め置きの元のソース（packages/web/src/routes/viewer.test.tsx）の「pushed comment events (S9)」の12本
// （元のソースでも落ちていた12本）を、文書の画面と部屋のつなぎ方に書き直したもの。T1-9。
//
// 元が落ちていた理由: 12本とも、jest の偽のタイマー（useFakeTimers）と @testing-library の waitFor に頼っていた。
// bun test では「Fake timers are not active」「not configured to support act(...)」で落ちる（この端末の元のソースで
// 確かめた: 18 pass / 12 fail）。中身の誤りではなく、時間に頼る書き方の問題。
// 書き直し: 時間に頼らない（偽の部屋から、つながった・切れた・届いたを、act の中で起こす）。
// 元のテストは、HTML の枠の中のコメントの通知（サイトごとのソケット）を見ていた。段1では、コメントの欄は外枠
// （T1-6b）と T1-7b に移り、文書のソケットは同時編集の部屋になった。各テストの頭に、元のテストの名前を書く。
// T2a-5: 素の文字の欄をエディターに替えたので、打つ・読むをエディターの形に直した（中身の確かめは同じ）。
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { NUDGE_DEBOUNCE_MS } from '@/comments/store'
import { setLocale } from '@/i18n'
import { frameServer, info } from '@/shell/topbar/testing'
import { bodyField, editors, fakeRooms, renderArtifact, settle, typeText } from './testing'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  editors.current = null
})

// 1. 元: "a reconnect re-reads the list"
test('S9-1 after a reconnect, the screen shows what the room has now (others’ edits made while away)', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  const room = rooms.last
  await room.connect('owner')
  await room.setState({ status: 'retrying', canEdit: false })
  await room.remoteType(0, 0, '切れている間に相手が書いた')
  await room.connect('owner')
  expect(bodyField()?.textContent).toBe('切れている間に相手が書いた')
  expect(screen.getByText('保存済み')).toBeTruthy()
})

// 2. 元: "a reconnect after an in-iframe navigation re-reads the CURRENT file"
test('S9-2 after moving to another document, reconnecting is about the CURRENT document', async () => {
  const rooms = fakeRooms()
  const server = frameServer()
  const { router } = await renderArtifact(server, rooms.factory)
  await rooms.last.connect('owner')
  server.store.artifact = info({ id: 'd2', title: '次の文書' })
  await act(async () => {
    await router.navigate('/d/d2')
  })
  await act(async () => {})
  const current = rooms.last
  expect(current.artifactId).toBe('d2')
  await current.setState({ status: 'signed-out', canEdit: false })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'つなぎ直す' }))
  })
  expect(current.reconnects).toBe(1)
  expect(rooms.rooms[0].reconnects).toBe(0)
})

// 3. 元: "while the stream is CONNECTED, the local user’s own create does not refetch the list"
test('S9-3 while connected, my own typing goes into the shared text once and nothing is read again', async () => {
  const rooms = fakeRooms()
  const server = frameServer()
  await renderArtifact(server, rooms.factory)
  await rooms.last.connect('owner')
  // つないだときは、切れていた間のコメントを読み直す（use-room の onState → signalComments。NUDGE_DEBOUNCE_MS 後に1回）。
  // その読み直しが数え始めの後に終わると、1件多く数えて揺れた（TF-11）。読み直しが届くまで待ってから数え始める。
  const threadReads = () => server.calls.filter((c) => c.method === 'GET' && c.path === '/api/artifacts/d1/threads')
  for (let i = 0; i < 100 && threadReads().length < 2; i++) await settle(NUDGE_DEBOUNCE_MS / 4)
  expect(threadReads()).toHaveLength(2)
  const before = server.calls.length
  const updates: Uint8Array[] = []
  rooms.last.doc.on('update', (update: Uint8Array) => updates.push(update))
  await typeText('あ')
  // 打った後に読み直しが起きるなら、その合図の待ちの間に届くはず。待ってから数える。
  await settle(NUDGE_DEBOUNCE_MS * 2)
  expect(rooms.last.text).toBe('あ')
  expect(updates).toHaveLength(1)
  expect(server.calls.length).toBe(before)
})

// 4. 元: "while the stream is NOT connected, the same create still refetches"
test('S9-4 while NOT connected (retrying), my typing is still kept in the local document for the reconnect', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  await rooms.last.connect('owner')
  await rooms.last.setState({ status: 'retrying', canEdit: false })
  await typeText('手元に残る')
  await rooms.last.connect('owner')
  expect(rooms.last.text).toBe('手元に残る')
  expect(bodyField()?.textContent).toBe('手元に残る')
})

// 5. 元: "while the stream is CONNECTED, the local user’s own reply does not refetch either"
test('S9-5 my own change is not echoed back into the editor (no duplicate)', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  await rooms.last.connect('owner')
  await typeText('abc')
  await typeText('d', 'keep')
  expect(bodyField()?.textContent).toBe('abcd')
  expect(rooms.last.text).toBe('abcd')
})

// 6. 元: "while the stream is NOT connected, the same reply still refetches"
test('S9-6 a signed-out screen keeps what I wrote, so nothing has to be fetched back', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  await rooms.last.connect('owner')
  await typeText('書きかけ')
  await rooms.last.setState({ status: 'signed-out', canEdit: false })
  expect(rooms.last.text).toBe('書きかけ')
  expect(bodyField()?.textContent).toBe('書きかけ')
})

// 7. 元: "resolve still refetches while the stream is connected (it is not pushed by design)"
test('S9-7 a title pushed by the room is shown at once, without reading the artifact again', async () => {
  const rooms = fakeRooms()
  const server = frameServer()
  await renderArtifact(server, rooms.factory)
  await rooms.last.connect('owner')
  const before = server.calls.length
  await rooms.last.title('新しい題', 10)
  expect(screen.getByRole('heading', { level: 1, name: '新しい題' })).toBeTruthy()
  expect(screen.getByRole('button', { name: /新しい題/ })).toBeTruthy()
  expect(server.calls.length).toBe(before)
})

// 8. 元: "unmount disposes the stream — the socket is closed and nothing redials"
test('S9-8 leaving the screen closes the room, and the frame forgets the status and people', async () => {
  const rooms = fakeRooms()
  const { view } = await renderArtifact(frameServer(), rooms.factory)
  await rooms.last.connect('owner')
  expect(rooms.last.destroyed).toBe(false)
  view.unmount()
  expect(rooms.rooms).toHaveLength(1)
  expect(rooms.last.destroyed).toBe(true)
})

// 9. 元: "navigating to ANOTHER site disposes the old socket and dials the new one"
test('S9-9 opening ANOTHER document closes the old room and opens the new one', async () => {
  const rooms = fakeRooms()
  const server = frameServer()
  const { router } = await renderArtifact(server, rooms.factory)
  await rooms.last.connect('owner')
  server.store.artifact = info({ id: 'd2', title: '次の文書' })
  await act(async () => {
    await router.navigate('/d/d2')
  })
  await act(async () => {})
  expect(rooms.rooms.map((r) => [r.artifactId, r.destroyed])).toEqual([
    ['d1', true],
    ['d2', false],
  ])
  expect(screen.getByText('読み込み中…')).toBeTruthy()
})

// 10. 元: "a typing ping renders on its thread — and a name in the PAYLOAD is never used"
test('S9-10 a peer cursor shows the name the room put in user.name — a name elsewhere in the PAYLOAD is never used', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  const room = rooms.last
  await room.connect('owner')
  await room.peer(11, {
    user: { id: 'u-haruka', name: 'はるか' },
    name: '社長',
    displayName: '社長',
    cursor: { anchor: room.position(0, 0), head: room.position(0, 0) },
  })
  const mark = document.querySelector('[data-cursor="u-haruka"]')
  expect(mark?.textContent).toContain('はるか')
  expect(document.body.textContent).not.toContain('社長')
})

// 11. 元: "a viewer’s newer ping REPLACES their older one — an indicator never piles up"
test('S9-11 a peer’s newer cursor REPLACES the older one — cursors never pile up', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  const room = rooms.last
  await room.remoteMarkdown('abcdef')
  await room.connect('owner')
  await room.peer(11, {
    user: { id: 'u-haruka', name: 'はるか' },
    cursor: { anchor: room.position(0, 1), head: room.position(0, 1) },
  })
  await room.peer(11, {
    user: { id: 'u-haruka', name: 'はるか' },
    cursor: { anchor: room.position(0, 5), head: room.position(0, 5) },
  })
  const marks = document.querySelectorAll('[data-cursor="u-haruka"]')
  expect(marks).toHaveLength(1)
  expect(marks[0]?.previousSibling?.textContent).toBe('abcde')
  // 相手が去る（状態が null）と、消える。
  await room.peer(11, null)
  expect(document.querySelectorAll('[data-cursor]')).toHaveLength(0)
})

// 12. 元: "typing a reply puts a typing frame on the socket, and blurring the composer takes it back"
// エディター（y-tiptap）は、欄にフォーカスがあるときだけ自分のカーソルを `cursor` に書き、離れたら消す。
// 本物のフォーカスが要るので、ここでは「名前を自分で書かない」ことと、離れた後に消えていることを見る。
// 入った・離れたの動きそのものは e2e/doc-editor（2人で開いて、相手のカーソルが出て消える）。
test('S9-12 my cursor state never carries a name of my own; after leaving the editor it is gone', async () => {
  const rooms = fakeRooms()
  await renderArtifact(frameServer(), rooms.factory)
  const room = rooms.last
  await room.connect('owner')
  await typeText('abc')
  await act(async () => {
    ;(bodyField() as HTMLElement).blur()
    fireEvent.blur(bodyField() as HTMLElement)
  })
  await settle()
  const sent = (room.awareness.getLocalState() ?? {}) as { cursor?: unknown; user?: { name?: string } }
  expect(sent.cursor ?? null).toBeNull()
  // 名前は部屋が入れる（画面が書いた user は部屋が捨てる）。画面は空の名前しか書かない。
  expect(sent.user?.name ?? '').toBe('')
})
