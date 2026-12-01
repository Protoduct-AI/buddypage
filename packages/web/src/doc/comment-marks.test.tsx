// 文書の画面とコメントの一覧のつなぎ（T2a-8）: 部屋の合図とつなぎ直しで読み直す。閲覧の人は読みに行かない。
// 印そのもの（前に打っても同じ字、消えたら外れる）は packages/editor/test/comments.test.ts と e2e/doc-comments。
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { act, cleanup } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { NUDGE_DEBOUNCE_MS } from '@/comments/store'
import { frameServer, withRole } from '@/shell/topbar/testing'
import { editors, fakeRooms, renderArtifact, settle } from './testing'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  editors.current = null
})

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

async function open(role: 'commenter' | 'viewer') {
  const server = frameServer({ artifact: withRole(role) })
  const rooms = fakeRooms()
  await renderArtifact(server, rooms.factory)
  await rooms.last.remoteMarkdown('本文です\n')
  await rooms.last.connect(role)
  await settle()
  await wait(NUDGE_DEBOUNCE_MS * 2)
  const reads = () => server.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/threads')).length
  return { server, room: rooms.last, reads }
}

test('the room signal makes the page read the comment list again (once for a burst)', async () => {
  const { room, reads } = await open('commenter')
  const before = reads()
  expect(before).toBeGreaterThanOrEqual(1)
  await room.comments()
  await room.comments()
  await wait(NUDGE_DEBOUNCE_MS * 3)
  expect(reads()).toBe(before + 1)
})

test('reconnecting reads the comment list again (signals sent while disconnected are not lost)', async () => {
  const { room, reads } = await open('commenter')
  const before = reads()
  await room.setState({ status: 'retrying', canEdit: false })
  await room.connect('commenter')
  await wait(NUDGE_DEBOUNCE_MS * 3)
  expect(reads()).toBe(before + 1)
})

test('a viewer never reads the comment list, even when a signal arrives', async () => {
  const { room, reads } = await open('viewer')
  await room.comments()
  await wait(NUDGE_DEBOUNCE_MS * 3)
  expect(reads()).toBe(0)
})
