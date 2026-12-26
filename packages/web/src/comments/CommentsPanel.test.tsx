import { expect, test } from 'bun:test'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { CommentsPanel } from './CommentsPanel'
import type { CommentItem, CommentThreadItem } from './use-comments'

const item = (fields: Partial<CommentItem> = {}): CommentItem => ({
  id: 'message',
  authorId: 'writer',
  author: 'はるか',
  authorKind: 'person',
  body: '最初のコメント',
  createdAt: 1_799_000_000_000,
  editedAt: null,
  deleted: false,
  ...fields,
})
const thread = (fields: Partial<CommentThreadItem> = {}): CommentThreadItem => ({
  id: 'thread',
  anchor: null,
  tabId: null,
  blockId: null,
  status: 'open',
  comments: [item()],
  ...fields,
})

interface Call {
  path: string
  method: string
  body?: string
}

/** 画面が送る位置の形（@app/editor の CommentAnchor）。 */
const ANCHOR = {
  v: 1,
  start: { item: { client: 1, clock: 0 }, assoc: 0 },
  end: { item: { client: 1, clock: 3 }, assoc: -1 },
}

function fixture(start: CommentThreadItem[] = []) {
  const calls: Call[] = []
  const store = {
    threads: start,
    deny: false,
    error: false,
    /** 読む（GET）だけを失敗させる。 */
    readError: false,
    /** 書き込みを、この答えで断る（422・413 など）。 */
    reject: null as { status: number; body: unknown } | null,
  }
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? init.body : undefined
    calls.push({ path, method, body })
    if (store.deny) return Response.json({}, { status: 404 })
    if (store.error) return Response.json({}, { status: 503 })
    if (method === 'GET' && store.readError) return Response.json({}, { status: 503 })
    if (method === 'GET') return Response.json({ threads: store.threads })
    if (store.reject) return Response.json(store.reject.body, { status: store.reject.status })
    const data = body ? JSON.parse(body) : {}
    if (path.endsWith('/send-to-agent')) {
      // エージェントに送る・取りやめる（T2a-9）。
      const sent = method === 'POST' ? { at: 1_799_000_000_020, by: 'writer', byName: 'はるか' } : null
      store.threads = store.threads.map((value) => ({ ...value, sentToAgent: sent }))
      return Response.json({ ok: true, sentToAgent: sent })
    }
    if (method === 'POST' && path.endsWith('/threads')) {
      store.threads = [
        ...store.threads,
        thread({ id: 'added', comments: [item({ id: 'added-note', body: data.body })] }),
      ]
    } else if (method === 'POST' && path.endsWith('/replies')) {
      store.threads = store.threads.map((value) => ({
        ...value,
        comments: [...value.comments, item({ id: 'reply', body: data.body })],
      }))
    } else if (method === 'PATCH') {
      store.threads = store.threads.map((value) =>
        data.status
          ? { ...value, status: data.status }
          : {
              ...value,
              comments: value.comments.map((entry) =>
                path.endsWith(`/${entry.id}`) ? { ...entry, body: data.body, editedAt: 1_799_000_000_010 } : entry,
              ),
            },
      )
    } else if (method === 'DELETE') {
      store.threads = store.threads.map((value) => ({
        ...value,
        comments: value.comments.map((entry) =>
          path.endsWith(`/${entry.id}`) ? { ...entry, body: null, deleted: true } : entry,
        ),
      }))
    }
    return Response.json({}, { status: method === 'POST' ? 201 : 200 })
  }
  return { calls, store, fetcher: fetcher as typeof fetch }
}

const setup = (fetcher: typeof fetch) => ({
  artifactId: 'doc',
  viewerId: 'writer',
  artifactRole: 'commenter' as const,
  open: true,
  onClose: () => {},
  fetcher,
  // 前は欄の既定が日本語だった（今は画面の言語。TI-2）。このテストは日本語の文で確かめる。
  locale: 'ja' as const,
})

test('the panel is absent for viewers and public-link readers without fetching any comments', () => {
  const { fetcher, calls } = fixture([thread()])
  const opts = setup(fetcher)
  const target = render(<CommentsPanel {...opts} artifactRole="viewer" />)
  expect(calls).toHaveLength(0)
  expect(screen.queryAllByRole('complementary')).toHaveLength(0)
  target.rerender(<CommentsPanel {...opts} artifactRole="editor" viewerId={null} />)
  expect(calls).toHaveLength(0)
  expect(screen.queryAllByRole('complementary')).toHaveLength(0)
})

test('opens with a heading; whole-document and positioned threads are listed, with the quoted text as text', async () => {
  const { fetcher, calls } = fixture([
    thread(),
    thread({
      id: 'positioned',
      anchor: ANCHOR,
      quote: '<b>選んだ字</b>',
      comments: [item({ id: 'p1', body: 'positioned note' })],
    }),
    thread({ id: 'tab', tabId: 'tab', comments: [item({ id: 't1', body: 'tab note' })] }),
  ])
  const { container } = render(<CommentsPanel {...setup(fetcher)} />)
  expect(await screen.findByText('最初のコメント')).toBeTruthy()
  expect(screen.getByText('positioned note')).toBeTruthy()
  expect(screen.getByText('tab note')).toBeTruthy()
  // 付けた文字の写しは、文字として出す（HTML にしない）。
  expect(screen.getByLabelText('コメントを付けた文字').textContent).toBe('<b>選んだ字</b>')
  expect(container.querySelector('blockquote b') === null).toBe(true)
  // 本文がまだ答えていない間は、「消えました」を出さない。
  expect(screen.queryByText('元の文字が消えました') === null).toBe(true)
  const box = screen.getByRole('textbox', { name: '全体へのコメント' }) as HTMLTextAreaElement
  const post = screen.getByRole('button', { name: '投稿する' }) as HTMLButtonElement
  expect(post.disabled).toBe(true)
  fireEvent.change(box, { target: { value: '  新しいコメント  ' } })
  fireEvent.click(post)
  expect(await screen.findByText('新しいコメント')).toBeTruthy()
  expect(calls.find((c) => c.method === 'POST')).toEqual({
    path: '/api/artifacts/doc/threads',
    method: 'POST',
    body: '{"body":"新しいコメント"}',
  })
  await waitFor(() => expect(box.value).toBe(''))
})

function Example({ fetcher }: { fetcher: typeof fetch }) {
  const [open, setOpen] = useState(false)
  const [tick, setTick] = useState(0)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        開く
      </button>
      <button type="button" onClick={() => setTick(tick + 1)}>
        親の更新 {tick}
      </button>
      <CommentsPanel {...setup(fetcher)} open={open} onClose={() => setOpen(false)} />
    </>
  )
}

test('opening, an equal-props re-render, Escape, and closing preserve the keyboard focus path', async () => {
  const { fetcher } = fixture()
  render(<Example fetcher={fetcher} />)
  const trigger = screen.getByRole('button', { name: '開く' })
  trigger.focus()
  fireEvent.click(trigger)
  const heading = screen.getByRole('heading', { name: 'コメント' })
  expect(document.activeElement).toBe(heading)
  await screen.findByText('コメントはまだありません。')
  const close = screen.getByRole('button', { name: 'コメントを閉じる' })
  close.focus()
  fireEvent.click(screen.getByRole('button', { name: '親の更新 0' }))
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Escape' })
  expect(screen.queryByRole('complementary') === null).toBe(true)
  expect(document.activeElement).toBe(trigger)
})

test('reply keeps its draft after failure and closes only after success; resolve stays reachable', async () => {
  const { fetcher, store } = fixture([thread()])
  render(<CommentsPanel {...setup(fetcher)} />)
  const card = await screen.findByRole('article')
  const reply = within(card).getByRole('button', { name: '返信' })
  fireEvent.click(reply)
  const input = screen.getByRole('textbox', { name: '返信の本文' }) as HTMLTextAreaElement
  expect(document.activeElement).toBe(input)
  expect(within(card).getByRole('button', { name: '解決にする' })).toBeTruthy()
  fireEvent.change(input, { target: { value: 'このまま残す' } })
  store.error = true
  fireEvent.click(within(card).getByRole('button', { name: '返信する' }))
  await screen.findByRole('alert')
  expect(input.value).toBe('このまま残す')
  store.error = false
  fireEvent.click(within(card).getByRole('button', { name: '返信する' }))
  await screen.findByText('このまま残す')
  await waitFor(() => expect(screen.queryByRole('textbox', { name: '返信の本文' }) === null).toBe(true))
  fireEvent.click(within(card).getByRole('button', { name: '解決にする' }))
  const reopen = await within(card).findByRole('button', { name: '開き直す' })
  expect(await within(card).findByText('解決済み')).toBeTruthy()
  await waitFor(() => expect((reopen as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(reopen)
  await within(card).findByRole('button', { name: '解決にする' })
})

test('a writer can edit and delete their own comment and a rejected edit keeps the text', async () => {
  const { fetcher, store } = fixture([
    thread({ comments: [item(), item({ id: 'other', authorId: 'another', body: '別の人のコメント' })] }),
  ])
  render(<CommentsPanel {...setup(fetcher)} />)
  await screen.findByText('別の人のコメント')
  expect(screen.getAllByRole('button', { name: '編集' })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: '削除' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
  const input = screen.getByRole('textbox', { name: 'コメントの本文' }) as HTMLTextAreaElement
  expect(input.value).toBe('最初のコメント')
  fireEvent.change(input, { target: { value: '直したコメント' } })
  store.error = true
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByRole('alert')
  expect(input.value).toBe('直したコメント')
  store.error = false
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByText('直したコメント')
  fireEvent.click(screen.getByRole('button', { name: '削除' }))
  expect(screen.getByText('このコメントを削除しますか？')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '削除' }))
  expect(await screen.findByText('このコメントは削除されました。')).toBeTruthy()
})

test('comment body with markup renders as text, with an explicit agent label and an unconditional close button', async () => {
  const html = '<img src="bad" onerror="alert(1)">'
  const { fetcher } = fixture([thread({ comments: [item({ body: html, authorKind: 'agent' })] })])
  let closed = 0
  const { container } = render(<CommentsPanel {...setup(fetcher)} onClose={() => closed++} locale="en" />)
  expect(await screen.findByText(html)).toBeTruthy()
  expect(screen.getByText('Agent')).toBeTruthy()
  expect(container.querySelector('img') === null).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Close comments' }))
  expect(closed).toBe(1)
})

test('a failed initial read can be retried; a later permission loss removes the panel and its data', async () => {
  const { fetcher, store } = fixture([thread()])
  store.error = true
  let closed = 0
  render(<CommentsPanel {...setup(fetcher)} onClose={() => closed++} />)
  await screen.findByRole('alert')
  store.error = false
  fireEvent.click(screen.getByRole('button', { name: '再読み込み' }))
  await screen.findByText('最初のコメント')
  store.deny = true
  // 書き込みの後の読み直しまでを act の中で済ませる。act の外だと、React の更新が次の act まで止まり、
  // 負荷のある機械で5秒の上限を超えていた（2026-11-25、ふだんでも約3.5秒かかっていた）。
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '解決にする' }))
  })
  await waitFor(() => expect(screen.queryByRole('complementary') === null).toBe(true))
  expect(screen.queryByText('最初のコメント') === null).toBe(true)
  expect(closed).toBe(1)
})

test('a response for the previous artifact cannot replace the current artifact’s comments', async () => {
  let complete: (response: Response) => void = () => {}
  const { fetcher } = fixture([thread({ comments: [item({ body: '今の文書' })] })])
  const deferred = ((input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === '/api/artifacts/doc/threads'
      ? new Promise<Response>((resolve) => {
          complete = resolve
        })
      : fetcher(input, init)) as typeof fetch
  const props = setup(deferred)
  const mounted = render(<CommentsPanel {...props} />)
  mounted.rerender(<CommentsPanel {...props} artifactId="next" />)
  await screen.findByText('今の文書')
  await act(async () => complete(Response.json({ threads: [thread({ comments: [item({ body: '前の文書' })] })] })))
  expect(screen.queryByText('前の文書') === null).toBe(true)
  expect(screen.getByText('今の文書')).toBeTruthy()
})

// fix 17: 読み直しに失敗したら、出ている一覧を残して「最新でないかも」の印を出す。読み直せたら消える。
test('a failed reload keeps the list with a not-up-to-date mark; a successful reload removes it', async () => {
  const { fetcher, store } = fixture([thread()])
  render(<CommentsPanel {...setup(fetcher)} />)
  await screen.findByText('最初のコメント')
  expect(screen.queryByText('最新でないかもしれません（読み込み直せませんでした）。') === null).toBe(true)
  store.readError = true
  const box = screen.getByRole('textbox', { name: '全体へのコメント' })
  fireEvent.change(box, { target: { value: '新しいコメント' } })
  // 書き込みは通り、その後の読み直しだけが失敗する。
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '投稿する' }))
  })
  const mark = await screen.findByText('最新でないかもしれません（読み込み直せませんでした）。')
  expect(mark.getAttribute('role')).toBe('status')
  expect(screen.getByText('最初のコメント')).toBeTruthy()
  expect(screen.queryByText('新しいコメント') === null).toBe(true)
  expect(screen.queryByRole('alert') === null).toBe(true) // 書き込みの失敗ではない
  store.readError = false
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }))
  })
  expect(await screen.findByText('新しいコメント')).toBeTruthy()
  await waitFor(() =>
    expect(screen.queryByText('最新でないかもしれません（読み込み直せませんでした）。') === null).toBe(true),
  )
})

// fix 17: 書き込みが 422・413 で断られたら、理由を画面に出す。下書きは残す。
test('a refused write shows the reason from the API (422 and 413) and keeps the draft', async () => {
  const { fetcher, store } = fixture([thread()])
  render(<CommentsPanel {...setup(fetcher)} />)
  await screen.findByText('最初のコメント')
  const box = screen.getByRole('textbox', { name: '全体へのコメント' }) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: '長すぎる本文' } })
  const cases: [number, unknown, string][] = [
    [
      422,
      { error: 'invalid_body', message: 'A comment needs 1 to 10000 characters of text.', fix: '…' },
      '本文は1〜10,000文字で書いてください。',
    ],
    [
      413,
      { error: 'too_large', message: 'The request is too large.', fix: '…' },
      '送った内容が大きすぎます。本文を短くしてください。',
    ],
    [
      422,
      { error: 'too_many_reactions', message: 'At most 20 different emojis per comment.', fix: '…' },
      '1つのコメントに付けられる絵文字は20種類までです。先にどれかを外してください。',
    ],
    // 知らない理由は、一般の言葉に API の文を添える。
    [
      422,
      { error: 'invalid_something', message: 'Something was wrong.', fix: '…' },
      '送った内容を受け付けられませんでした。 (Something was wrong.)',
    ],
    // 形の無い答えでも、断られたことは伝える。
    [422, 'not json', '送った内容を受け付けられませんでした。'],
  ]
  for (const [status, body, text] of cases) {
    store.reject = { status, body }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '投稿する' }))
    })
    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(alert.textContent).toBe(text))
    expect(box.value).toBe('長すぎる本文')
  }
  store.reject = null
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '投稿する' }))
  })
  expect(await screen.findByText('長すぎる本文')).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('alert') === null).toBe(true))
})

test('the refusal reasons are in English too', async () => {
  const { fetcher, store } = fixture([thread()])
  render(<CommentsPanel {...setup(fetcher)} locale="en" />)
  await screen.findByText('最初のコメント')
  fireEvent.change(screen.getByRole('textbox', { name: 'Comment on the whole artifact' }), { target: { value: 'x' } })
  store.reject = { status: 422, body: { error: 'invalid_body', message: 'm', fix: 'f' } }
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Post comment' }))
  })
  expect((await screen.findByRole('alert')).textContent).toBe('A comment needs 1 to 10,000 characters.')
})

// 止め置きの Composer.test.tsx の「an in-flight write cannot be double-submitted」を書き直して戻した（T2a-8。(イ)）。
test('while a write is in flight, the post button is disabled and a second click sends nothing', async () => {
  let release: () => void = () => {}
  const { fetcher, calls } = fixture([thread()])
  const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'POST')
      await new Promise<void>((r) => {
        release = r
      })
    return fetcher(input, init)
  }) as typeof fetch
  render(<CommentsPanel {...setup(slow)} artifactId="slow-doc" />)
  await screen.findByText('最初のコメント')
  const box = screen.getByRole('textbox', { name: '全体へのコメント' })
  fireEvent.change(box, { target: { value: '一度だけ' } })
  const post = screen.getByRole('button', { name: '投稿する' }) as HTMLButtonElement
  fireEvent.click(post)
  await waitFor(() => expect(post.disabled).toBe(true))
  fireEvent.click(post)
  fireEvent.submit(post.closest('form') as HTMLFormElement)
  await act(async () => release())
  expect(await screen.findByText('一度だけ')).toBeTruthy()
  expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
})

test('send to agent (T2a-9): a commenter sends an open thread, sees who sent it, and can take it back', async () => {
  const { fetcher, calls } = fixture([thread()])
  render(<CommentsPanel {...setup(fetcher)} />)
  fireEvent.click(await screen.findByRole('button', { name: 'エージェントに送る' }))
  expect(await screen.findByText('はるかさんがエージェントに送りました')).toBeTruthy()
  expect(calls.some((c) => c.method === 'POST' && c.path === '/api/threads/thread/send-to-agent')).toBe(true)
  // 送った後は、送るボタンを出さない。
  expect(screen.queryByRole('button', { name: 'エージェントに送る' }) === null).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '送るのをやめる' }))
  expect(await screen.findByRole('button', { name: 'エージェントに送る' })).toBeTruthy()
  expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/threads/thread/send-to-agent')).toBe(true)
})

test('send to agent (T2a-9): not offered for a resolved thread; only the sender or the owner may take it back', async () => {
  const sent = { at: 1_799_000_000_020, by: 'someone-else', byName: 'みき' }
  const { fetcher } = fixture([thread({ status: 'resolved' }), thread({ id: 'sent', sentToAgent: sent })])
  const view = render(<CommentsPanel {...setup(fetcher)} />)
  expect(await screen.findByText('みきさんがエージェントに送りました')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'エージェントに送る' }) === null).toBe(true)
  expect(screen.queryByRole('button', { name: '送るのをやめる' }) === null).toBe(true)
  view.unmount()
  render(<CommentsPanel {...setup(fetcher)} artifactRole="owner" />)
  expect(await screen.findByRole('button', { name: '送るのをやめる' })).toBeTruthy()
})

test('agent comments (T2a-9, SPEC v05 5章): always the agent mark and who asked; the agent name only when the server gives it', async () => {
  const { fetcher } = fixture([
    thread({
      comments: [
        item(),
        item({
          id: 'a1',
          authorKind: 'agent',
          authorId: 'key-owner',
          author: '鍵の持ち主',
          requestedBy: 'writer',
          requestedByName: 'はるか',
          agentName: 'Writer Bot',
          body: '直しました',
        }),
        item({
          id: 'a2',
          authorKind: 'agent',
          author: '鍵の持ち主',
          requestedByName: null,
          agentName: null,
          body: 'もう1つ',
        }),
      ],
    }),
  ])
  render(<CommentsPanel {...setup(fetcher)} />)
  expect(await screen.findByText('直しました')).toBeTruthy()
  expect(screen.getByText('Writer Bot')).toBeTruthy()
  expect(screen.getAllByText('エージェント')).toHaveLength(2)
  // だれのエージェントか（鍵を出した人）と、ほかの人が頼んだときは、頼んだ人（T2a-9 のレビュー1）。
  expect(screen.getAllByText('鍵の持ち主さんのエージェント')).toHaveLength(2)
  expect(screen.getByText('はるかさんの依頼')).toBeTruthy()
  // 鍵を出した人が自分で頼んだ（頼んだ人の無い古い答えも同じ）ときは、「依頼」を重ねて出さない。
  expect(screen.getAllByText(/さんの依頼$/)).toHaveLength(1)
})
