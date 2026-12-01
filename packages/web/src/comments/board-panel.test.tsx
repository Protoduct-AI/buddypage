// T3b-1: 右の欄の、ボードのスレッド（位置は要素か点）。ピンの側は board/comments/。文書の欄の動きは positioned.test.tsx。
import { afterEach, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CommentsPanel } from './CommentsPanel'
import { commentStore } from './store'
import type { CommentItem, CommentThreadItem } from './use-comments'

afterEach(() => cleanup())

const item = (fields: Partial<CommentItem> = {}): CommentItem => ({
  id: 'c1',
  authorId: 'writer',
  author: 'はるか',
  authorKind: 'person',
  body: '本文',
  createdAt: 1_799_000_000_000,
  editedAt: null,
  deleted: false,
  ...fields,
})
const thread = (fields: Partial<CommentThreadItem> = {}): CommentThreadItem => ({
  id: 'th1',
  anchor: { board: 1, element: 'e1' },
  tabId: null,
  blockId: null,
  quote: '付箋の文字',
  status: 'open',
  comments: [item()],
  ...fields,
})

function fixture(start: CommentThreadItem[]) {
  const calls: { path: string; method: string; body?: string }[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({ path: String(input), method, body: typeof init?.body === 'string' ? init.body : undefined })
    if (method === 'GET') return Response.json({ threads: start })
    return Response.json({ ok: true }, { status: method === 'POST' ? 201 : 200 })
  }) as typeof fetch
  return { calls, fetcher }
}

let n = 0
const props = (fetcher: typeof fetch) => ({
  artifactId: `board${++n}`,
  viewerId: 'writer',
  artifactRole: 'commenter' as const,
  open: true,
  onClose: () => {},
  fetcher,
  locale: 'ja' as const,
  artifactKind: 'board',
})

test('a board thread whose element is gone (or with an old place) is a comment without a place; a live one offers "show on the board"', async () => {
  const { fetcher } = fixture([
    thread(),
    thread({ id: 'th2', anchor: { board: 1, element: 'gone' }, comments: [item({ id: 'c2', body: '消えた' })] }),
    thread({ id: 'th3', anchor: { legacy: true }, quote: null, comments: [item({ id: 'c3', body: '古い' })] }),
    thread({ id: 'th4', anchor: null, quote: null, comments: [item({ id: 'c4', body: '全体' })] }),
  ])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('全体')
  const store = commentStore(p.artifactId, 'writer', fetcher)
  const revealed: string[] = []
  const off = store.onReveal((id) => revealed.push(id))
  act(() => store.setLive(new Set(['th1'])))
  const [live, gone, old, whole] = screen.getAllByRole('article')
  expect(within(gone!).getByText('位置の無いコメント（元の要素が消えました）')).toBeTruthy()
  expect(within(old!).getByText('位置の無いコメント（元の要素が消えました）')).toBeTruthy()
  // 初めから位置の無い（全体への）コメントには、何も付けない。
  expect(within(whole!).queryByText(/位置の無い/)).toBeNull()
  expect(within(live!).queryByText(/位置の無い/)).toBeNull()
  // 文書の言葉は出さない。
  expect(screen.queryByText('元の文字が消えました')).toBeNull()
  expect(screen.queryByRole('button', { name: '本文で見る' })).toBeNull()
  fireEvent.click(within(live!).getByRole('button', { name: 'ボードで見る' }))
  expect(revealed).toEqual(['th1'])
  // 全体へのコメントの欄は「ボード全体へ」。
  expect(screen.getByLabelText('ボード全体へのコメント')).toBeTruthy()
  off()
})

test('a draft on an element shows its text; a draft on a spot has no quote; posting sends the board anchor', async () => {
  const { calls, fetcher } = fixture([])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('コメントはまだありません。')
  const store = commentStore(p.artifactId, 'writer', fetcher)
  act(() => store.startDraft({ anchor: { board: 1, element: 'e1' }, quote: '付箋の文字', blockId: null, tabId: null }))
  const draft = await screen.findByTestId('comment-draft')
  expect(within(draft).getByText('付箋の文字')).toBeTruthy()
  fireEvent.change(within(draft).getByLabelText('選んだ要素へのコメント'), { target: { value: 'ここを直したい' } })
  await act(async () => {
    fireEvent.click(within(draft).getByRole('button', { name: '投稿する' }))
  })
  await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
  const post = calls.find((c) => c.method === 'POST')
  expect(JSON.parse(post?.body ?? '{}')).toEqual({
    body: 'ここを直したい',
    anchor: { board: 1, element: 'e1' },
    quote: '付箋の文字',
    blockId: null,
    tabId: null,
  })
  act(() => store.startDraft({ anchor: { board: 1, point: { x: 1, y: 2 } }, quote: '', blockId: null, tabId: null }))
  const spot = await screen.findByTestId('comment-draft')
  expect(within(spot).getByLabelText('この場所へのコメント')).toBeTruthy()
  expect(within(spot).queryByRole('blockquote')).toBeNull()
  expect(spot.querySelector('blockquote')).toBeNull()
})
