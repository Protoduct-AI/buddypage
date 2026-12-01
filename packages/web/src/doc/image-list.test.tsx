// 画像の仕上げ（T2b-5）: 取り消しの呼び方、上げた直後の取り消しの待ち、画像の一覧の画面。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { ImageList } from './image-list'
import { ImageRemoveError, cleanupImages, removeImage, removeJustUploaded, removeProblemText } from './images'

const A = '0123456789abcdef0123456789abcdef'
const B = 'b'.repeat(32)
const C = 'c'.repeat(32)

type Call = { method: string; url: string }
let calls: Call[] = []
let answer: (call: Call) => Response
const realFetch = globalThis.fetch

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  setLocale('ja')
  calls = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: String(input) }
    calls.push(call)
    return answer(call)
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  cleanup()
})

describe('removing through the API', () => {
  test('DELETE the document’s own attachment route; the refusals map to words', async () => {
    answer = () => json(200, { id: A, removed: true })
    await removeImage('doc-1', A)
    expect(calls).toEqual([{ method: 'DELETE', url: `/api/artifacts/doc-1/attachments/${A}` }])
    for (const [status, error, problem] of [
      [409, 'attachment_in_body', 'inBody'],
      [409, 'attachment_in_version', 'inVersion'],
      [403, 'role_too_low', 'forbidden'],
      [404, 'not_found', 'gone'],
      [503, 'room_unavailable', 'failed'],
    ] as const) {
      answer = () => json(status, { error })
      const err = await removeImage('doc-1', A).catch((e) => e)
      expect(err).toBeInstanceOf(ImageRemoveError)
      expect((err as ImageRemoveError).problem).toBe(problem)
    }
    expect(removeProblemText('inVersion')).toContain('版')
  })

  test('a bad ID never reaches the server', async () => {
    answer = () => json(200, {})
    const err = await removeImage('doc-1', '../x').catch((e) => e)
    expect((err as ImageRemoveError).problem).toBe('gone')
    expect(calls).toEqual([])
  })

  test('just uploaded: while the room has not yet seen the image taken out (409 in body), it tries again; other refusals stop at once', async () => {
    let n = 0
    answer = () => (++n < 3 ? json(409, { error: 'attachment_in_body' }) : json(200, { id: A, removed: true }))
    await removeJustUploaded('doc-1', A, [1, 1, 1])
    expect(calls.length).toBe(3)
    calls = []
    answer = () => json(409, { error: 'attachment_in_version' })
    const err = await removeJustUploaded('doc-1', A, [1, 1, 1]).catch((e) => e)
    expect((err as ImageRemoveError).problem).toBe('inVersion')
    expect(calls.length).toBe(1)
    calls = []
    answer = () => json(409, { error: 'attachment_in_body' })
    const late = await removeJustUploaded('doc-1', A, [1, 1]).catch((e) => e)
    expect((late as ImageRemoveError).problem).toBe('inBody')
    expect(calls.length).toBe(3)
  })

  test('the cleanup goes on while some are left, and stops when nothing moves', async () => {
    const rounds = [
      { removed: Array(40).fill(A), remaining: 3 },
      { removed: [A, B, C], remaining: 0 },
    ]
    answer = () => json(200, rounds.shift())
    expect(await cleanupImages('doc-1')).toEqual({ removed: 43 })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /api/artifacts/doc-1/attachments/cleanup',
      'POST /api/artifacts/doc-1/attachments/cleanup',
    ])
    calls = []
    answer = () => json(200, { removed: [], remaining: 2 })
    expect(await cleanupImages('doc-1')).toEqual({ removed: 0 })
    expect(calls.length).toBe(1)
  })
})

describe('the image list', () => {
  const listing = {
    images: [
      { id: A, mediaType: 'image/png', sizeBytes: 2048, createdAt: 1, inBody: true, inVersion: false },
      { id: B, mediaType: 'image/png', sizeBytes: 10, createdAt: 2, inBody: false, inVersion: true },
      { id: C, mediaType: 'image/png', sizeBytes: 10, createdAt: 3, inBody: false, inVersion: false },
    ],
    limit: 300,
  }

  test('each image says how it is used; only an unused one can be removed; thumbnails come only from the document’s route', async () => {
    answer = () => json(200, listing)
    render(<ImageList artifactId="doc-1" open onOpenChange={() => {}} />)
    const items = await screen.findAllByTestId('doc-image-item')
    expect(items.map((li) => li.getAttribute('aria-label'))).toEqual([
      '画像 1: 本文で使っています',
      '画像 2: 保存した版に入っています',
      '画像 3: 使っていません',
    ])
    expect(within(items[0]!).queryByRole('button')).toBeNull()
    expect(within(items[1]!).queryByRole('button')).toBeNull()
    expect(within(items[2]!).getByRole('button', { name: '画像 3 を取り消す' })).toBeTruthy()
    for (const img of document.querySelectorAll('[data-testid="doc-image-list"] img')) {
      expect(img.getAttribute('src')?.startsWith('/api/artifacts/doc-1/attachments/')).toBe(true)
      expect(img.getAttribute('alt')).toBe('')
    }
    expect(screen.getByTestId('doc-image-count').textContent).toBe('3 / 300 枚')
  })

  test('removing one calls DELETE and reads the list again', async () => {
    let removed = false
    answer = (call) => {
      if (call.method === 'DELETE') {
        removed = true
        return json(200, { id: C, removed: true })
      }
      return json(200, removed ? { ...listing, images: listing.images.slice(0, 2) } : listing)
    }
    render(<ImageList artifactId="doc-1" open onOpenChange={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '画像 3 を取り消す' }))
    await waitFor(() => expect(screen.getAllByTestId('doc-image-item').length).toBe(2))
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([
      `/api/artifacts/doc-1/attachments/${C}`,
    ])
  })

  test('removing all unused asks first; cancelling sends nothing', async () => {
    answer = (call) => (call.url.endsWith('/cleanup') ? json(200, { removed: [C], remaining: 0 }) : json(200, listing))
    render(<ImageList artifactId="doc-1" open onOpenChange={() => {}} />)
    fireEvent.click(await screen.findByTestId('doc-image-cleanup'))
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.some((c) => c.url.endsWith('/cleanup'))).toBe(false)
    fireEvent.click(screen.getByTestId('doc-image-cleanup'))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }))
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/cleanup'))).toBe(true))
  })

  test('no unused image: no cleanup button; a failed list says so', async () => {
    answer = () => json(200, { ...listing, images: listing.images.slice(0, 2) })
    const view = render(<ImageList artifactId="doc-1" open onOpenChange={() => {}} />)
    await screen.findAllByTestId('doc-image-item')
    expect(screen.queryByTestId('doc-image-cleanup')).toBeNull()
    view.unmount()
    answer = () => json(503, { error: 'room_unavailable' })
    render(<ImageList artifactId="doc-1" open onOpenChange={() => {}} />)
    expect((await screen.findByRole('alert')).textContent).toContain('読み込めませんでした')
  })
})
