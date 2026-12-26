// コメントの欄のメンション（T2b-7）。止め置きの CommentPopover.test.tsx#mentions（Glance。MIT。「Esc は、先に候補の
// 窓を閉じる。2回目で欄を閉じる」）を、今の欄（CommentsPanel）で書き直して戻した。ほかは T2b-7 で足した。
import { expect, test } from 'bun:test'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { CommentsPanel } from './CommentsPanel'
import type { CommentItem, CommentThreadItem } from './use-comments'

// 欄の文は辞書から（TI-2）。このテストは日本語の画面で見る（ブラウザーの言語に任せない）。
setLocale('ja')

const item = (fields: Partial<CommentItem> = {}): CommentItem => ({
  id: 'c1',
  authorId: 'writer',
  author: 'はるか',
  authorKind: 'person',
  body: '最初',
  createdAt: 1_799_000_000_000,
  editedAt: null,
  deleted: false,
  ...fields,
})
const thread = (fields: Partial<CommentThreadItem> = {}): CommentThreadItem => ({
  id: 't1',
  anchor: null,
  tabId: null,
  blockId: null,
  status: 'open',
  comments: [item()],
  ...fields,
})

function fixture(threads: CommentThreadItem[], people: { id: string; name: string | null }[]) {
  const calls: { path: string; method: string; body?: string }[] = []
  const candidates = [
    { id: 'u-ume', name: '梅野' },
    { id: 'u-ito', name: '伊藤' },
  ]
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ path, method, body: typeof init?.body === 'string' ? init.body : undefined })
    if (path.includes('/mentionable')) {
      const q = new URL(path, 'https://x').searchParams.get('q') ?? ''
      return Response.json({ people: candidates.filter((c) => c.name.includes(q)) })
    }
    if (method === 'GET') return Response.json({ threads, people })
    return Response.json({}, { status: 201 })
  }
  return { calls, fetcher: fetcher as typeof fetch }
}

const props = (fetcher: typeof fetch, onClose = () => {}) => ({
  artifactId: 'doc',
  viewerId: 'writer',
  artifactRole: 'commenter' as const,
  open: true,
  onClose,
  fetcher,
  // 欄の既定は画面の言語（TI-2）。このテストは日本語の文で確かめる。
  locale: 'ja' as const,
})

test('本文のメンションは、今の名前のチップ。名前を引けない人は「見られない人」（ID しか無い本文から名前は出ない）', async () => {
  const { fetcher } = fixture(
    [thread({ comments: [item({ body: '見て @[](person:u-ume) と @[古い名前](person:u-gone)' })] })],
    [{ id: 'u-ume', name: '梅野' }],
  )
  const { container } = render(<CommentsPanel {...props(fetcher)} />)
  await screen.findByText('@梅野')
  const chips = [...container.querySelectorAll('.chip-mention')].map((c) => c.textContent)
  expect(chips).toEqual(['@梅野', '@見られない人'])
  expect(container.textContent).not.toContain('古い名前')
  expect(container.textContent).not.toContain('person:')
})

test('@ で候補（文書のコメントを見られる人）を出し、Enter で入れる。送る本文は @[名前](person:ID)', async () => {
  const { fetcher, calls } = fixture([], [])
  render(<CommentsPanel {...props(fetcher)} />)
  const box = (await screen.findByRole('textbox', { name: '全体へのコメント' })) as HTMLTextAreaElement
  act(() => box.focus())
  fireEvent.change(box, { target: { value: 'こんにちは @梅', selectionStart: 8 } })
  box.setSelectionRange(8, 8)
  fireEvent.select(box)
  const option = await screen.findByRole('option', { name: /梅野/ })
  expect(option.getAttribute('aria-selected')).toBe('true')
  expect(box.getAttribute('aria-activedescendant')).toBe(option.id)
  const query = calls.find((c) => c.path.includes('/mentionable'))
  expect(query?.path).toContain('in=comment')
  fireEvent.keyDown(box, { key: 'Enter' })
  await waitFor(() => expect(box.value).toBe('こんにちは @梅野 '))
  expect(screen.queryByRole('option')).toBeNull()
  fireEvent.change(box, { target: { value: 'こんにちは @梅野 よろしく' } })
  fireEvent.submit(box.closest('form')!)
  await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
  const sent = JSON.parse(calls.find((c) => c.method === 'POST')!.body!)
  expect(sent).toEqual({ body: 'こんにちは @[梅野](person:u-ume) よろしく' })
})

test('Esc は、先に候補の窓を閉じる。2回目で欄を閉じる（CommentPopover#mentions）', async () => {
  let closed = 0
  const { fetcher } = fixture([], [])
  render(<CommentsPanel {...props(fetcher, () => closed++)} />)
  const box = (await screen.findByRole('textbox', { name: '全体へのコメント' })) as HTMLTextAreaElement
  act(() => box.focus())
  fireEvent.change(box, { target: { value: '@' } })
  box.setSelectionRange(1, 1)
  fireEvent.select(box)
  await screen.findByRole('listbox')
  fireEvent.keyDown(box, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
  expect(closed).toBe(0)
  fireEvent.keyDown(box, { key: 'Escape' })
  expect(closed).toBe(1)
})

test('メンションを選ばずに打った @名前 は、ただの文字（ID を作らない）', async () => {
  const { fetcher, calls } = fixture([], [])
  render(<CommentsPanel {...props(fetcher)} />)
  const box = (await screen.findByRole('textbox', { name: '全体へのコメント' })) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: '@梅野 さん' } })
  fireEvent.submit(box.closest('form')!)
  await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
  expect(JSON.parse(calls.find((c) => c.method === 'POST')!.body!)).toEqual({ body: '@梅野 さん' })
})
