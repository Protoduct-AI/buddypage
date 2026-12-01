// 選んだ文字へのコメントの欄の側（T2a-8）。本文の側（印、前に打っても同じ字）は packages/editor/test/comments.test.ts と
// e2e/doc-comments.spec.ts。ここは、置き場（store.ts）と欄の受け渡し、持ち主の削除、その場の配信の合図。
import { afterEach, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { docTabs } from '@/doc/tabs/store'
import { CommentsPanel } from './CommentsPanel'
import { NUDGE_DEBOUNCE_MS, SAFETY_POLL_MS, commentStore, signalComments } from './store'
import type { CommentItem, CommentThreadItem } from './use-comments'

afterEach(() => cleanup())

const ANCHOR = {
  v: 1,
  start: { item: { client: 1, clock: 0 }, assoc: 0 },
  end: { item: { client: 1, clock: 3 }, assoc: -1 },
}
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
  anchor: ANCHOR,
  tabId: 'tab1',
  blockId: 'b1',
  quote: '大事な言葉',
  status: 'open',
  comments: [item()],
  ...fields,
})

function fixture(start: CommentThreadItem[]) {
  const calls: { path: string; method: string; body?: string }[] = []
  const data = { threads: start }
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? init.body : undefined
    calls.push({ path: String(input), method, body })
    if (method === 'GET') return Response.json({ threads: data.threads })
    return Response.json({ ok: true }, { status: method === 'POST' ? 201 : 200 })
  }) as typeof fetch
  return { calls, data, fetcher }
}

let n = 0
const props = (fetcher: typeof fetch, role: 'commenter' | 'owner' | 'editor' = 'commenter') => {
  const artifactId = `doc${++n}`
  return {
    artifactId,
    viewerId: 'writer',
    artifactRole: role,
    open: true,
    onClose: () => {},
    fetcher,
    locale: 'ja' as const,
  }
}

test('a positioned thread whose text is gone says so; a live one offers "show in the document"', async () => {
  const { fetcher } = fixture([
    thread(),
    thread({ id: 'th2', quote: '消えた字', comments: [item({ id: 'c2', body: '二つめ' })] }),
  ])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('二つめ')
  const store = commentStore(p.artifactId, 'writer', fetcher)
  const revealed: string[] = []
  const off = store.onReveal((id) => revealed.push(id))
  act(() => store.setLive(new Set(['th1'])))
  const [live, gone] = screen.getAllByRole('article')
  expect(within(gone).getByText('元の文字が消えました')).toBeTruthy()
  expect(within(gone).queryByRole('button', { name: '本文で見る' }) === null).toBe(true)
  expect(within(live).queryByText('元の文字が消えました') === null).toBe(true)
  fireEvent.click(within(live).getByRole('button', { name: '本文で見る' }))
  expect(revealed).toEqual(['th1'])
  expect(live.hasAttribute('data-active')).toBe(true)
  off()
})

test('a whole-document thread never says the text is gone', async () => {
  const { fetcher } = fixture([thread({ anchor: null, quote: null, tabId: null, blockId: null })])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('本文')
  act(() => commentStore(p.artifactId, 'writer', fetcher).setLive(new Set()))
  expect(screen.queryByText('元の文字が消えました') === null).toBe(true)
})

test('a draft from the selection shows the quote and posts the anchor, quote, block and tab; cancel drops it', async () => {
  const { fetcher, calls } = fixture([])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('コメントはまだありません。')
  const store = commentStore(p.artifactId, 'writer', fetcher)
  let opened = 0
  const off = store.onPanelRequest(() => opened++)
  act(() => store.startDraft({ anchor: ANCHOR as never, quote: '選んだ<字>', blockId: 'b9', tabId: 'tab1' }))
  expect(opened).toBe(1)
  const draft = screen.getByTestId('comment-draft')
  expect(within(draft).getByLabelText('コメントを付けた文字').textContent).toBe('選んだ<字>')
  const box = within(draft).getByRole('textbox', { name: '選んだ文字へのコメント' })
  expect(document.activeElement).toBe(box)
  fireEvent.change(box, { target: { value: 'ここを直したい' } })
  await act(async () => {
    fireEvent.click(within(draft).getByRole('button', { name: '投稿する' }))
  })
  const post = calls.find((c) => c.method === 'POST')
  expect(post?.path).toBe(`/api/artifacts/${p.artifactId}/threads`)
  expect(JSON.parse(post?.body ?? '{}')).toEqual({
    body: 'ここを直したい',
    anchor: ANCHOR,
    quote: '選んだ<字>',
    blockId: 'b9',
    tabId: 'tab1',
  })
  await waitFor(() => expect(screen.queryByTestId('comment-draft') === null).toBe(true))
  // 欄が消えても、焦点は頁の外へ落ちず、コメントの欄の見出しにある（TF-6）。
  const heading = screen.getByRole('heading', { name: 'コメント' })
  expect(document.activeElement).toBe(heading)
  act(() => store.startDraft({ anchor: ANCHOR as never, quote: 'もう一度', blockId: null, tabId: null }))
  fireEvent.click(within(screen.getByTestId('comment-draft')).getByRole('button', { name: 'キャンセル' }))
  expect(screen.queryByTestId('comment-draft') === null).toBe(true)
  expect(document.activeElement).toBe(heading)
  // 投稿の答えを待つ間に人が欄の外へ移ったら、答えが来ても見出しへ引き戻さない。
  const outside = document.createElement('button')
  document.body.append(outside)
  act(() => store.startDraft({ anchor: ANCHOR as never, quote: '三つめ', blockId: null, tabId: null }))
  const again = screen.getByTestId('comment-draft')
  fireEvent.change(within(again).getByRole('textbox', { name: '選んだ文字へのコメント' }), {
    target: { value: '待つ間に移る' },
  })
  await act(async () => {
    fireEvent.click(within(again).getByRole('button', { name: '投稿する' }))
    outside.focus()
  })
  await waitFor(() => expect(screen.queryByTestId('comment-draft') === null).toBe(true))
  expect(document.activeElement).toBe(outside)
  outside.remove()
  off()
})

test("the owner can delete someone else's comment (not edit it); a commenter cannot", async () => {
  const others = [
    thread({ comments: [item({ id: 'mine' }), item({ id: 'theirs', authorId: 'someone', body: '荒らし' })] }),
  ]
  const owner = fixture(others)
  const p = { ...props(owner.fetcher, 'owner') }
  const view = render(<CommentsPanel {...p} />)
  await screen.findByText('荒らし')
  expect(screen.getAllByRole('button', { name: '編集' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '削除（持ち主として）' }))
  expect(screen.getByText('ほかの人のコメントを削除しますか？ 削除したことは記録に残ります。')).toBeTruthy()
  // 確かめの「削除」（自分のコメントの「削除」より後ろにある）。
  const confirm = screen.getAllByRole('button', { name: '削除' }).at(-1) as HTMLElement
  await act(async () => {
    fireEvent.click(confirm)
  })
  expect(owner.calls.find((c) => c.method === 'DELETE')?.path).toBe('/api/threads/th1/comments/theirs')
  view.unmount()

  const commenter = fixture(others)
  render(<CommentsPanel {...props(commenter.fetcher, 'commenter')} />)
  await screen.findByText('荒らし')
  expect(screen.queryByRole('button', { name: '削除（持ち主として）' }) === null).toBe(true)
  expect(screen.getAllByRole('button', { name: '削除' })).toHaveLength(1)
})

test('the room signal reloads once (debounced), without the old 10-second polling', async () => {
  const { fetcher, calls, data } = fixture([thread({ comments: [item({ body: '前' })] })])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('前')
  expect(SAFETY_POLL_MS).toBeGreaterThanOrEqual(60_000)
  const reads = () => calls.filter((c) => c.method === 'GET').length
  const before = reads()
  data.threads = [thread({ comments: [item({ body: '後' })] })]
  signalComments(p.artifactId, fetcher)
  signalComments(p.artifactId, fetcher)
  signalComments('another-doc', fetcher)
  expect(await screen.findByText('後')).toBeTruthy()
  await new Promise((r) => setTimeout(r, NUDGE_DEBOUNCE_MS * 2))
  expect(reads()).toBe(before + 1)
})

test('a signal while a write is in flight reloads after the write', async () => {
  let release: () => void = () => {}
  const base = fixture([thread({ comments: [item({ body: '前' })] })])
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET')
      await new Promise<void>((r) => {
        release = r
      })
    return base.fetcher(input, init)
  }) as typeof fetch
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('前')
  const store = commentStore(p.artifactId, 'writer', fetcher)
  let done: Promise<boolean> = Promise.resolve(false)
  act(() => {
    done = store.mutate('/api/threads/th1', 'PATCH', { status: 'resolved' })
  })
  base.data.threads = [thread({ comments: [item({ body: '後' })] })]
  signalComments(p.artifactId, fetcher)
  await act(async () => {
    release()
    await done
  })
  expect(await screen.findByText('後')).toBeTruthy()
})

test('clicking a mark opens the thread: the panel is asked to open and the card becomes active', async () => {
  const { fetcher } = fixture([thread()])
  const p = props(fetcher)
  render(<CommentsPanel {...p} />)
  await screen.findByText('本文')
  const store = commentStore(p.artifactId, 'writer', fetcher)
  let opened = 0
  const off = store.onPanelRequest(() => opened++)
  act(() => store.openThread('th1'))
  expect(opened).toBe(1)
  expect(screen.getByRole('article').hasAttribute('data-active')).toBe(true)
  off()
})

test('文書のタブが2つ以上なら、スレッドのあるタブの名前を出す（T2b-9）。1つなら出さない', async () => {
  const { fetcher } = fixture([
    thread({ tabId: 'tab2' }),
    thread({ id: 'th2', tabId: 'tab1', comments: [item({ id: 'c2', body: '二つめ' })] }),
  ])
  const p = props(fetcher)
  act(() => docTabs.publish(p.artifactId, [{ id: 'tab1', title: '' }]))
  render(<CommentsPanel {...p} />)
  await screen.findByText('二つめ')
  expect(screen.queryByTestId('thread-tab')).toBeNull()
  act(() =>
    docTabs.publish(p.artifactId, [
      { id: 'tab1', title: '' },
      { id: 'tab2', title: '付録' },
    ]),
  )
  const [first, second] = screen.getAllByRole('article')
  expect(within(first as HTMLElement).getByTestId('thread-tab').textContent).toBe('タブ: 付録')
  expect(within(second as HTMLElement).getByTestId('thread-tab').textContent).toBe('タブ: タブ 1')
  act(() => docTabs.clear(p.artifactId))
})
