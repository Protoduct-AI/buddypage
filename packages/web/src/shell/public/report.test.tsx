// TK-4: 公開の画面の「通報する」と、運営が止めたリンクの表示（クラウド版）。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, renderFrame } from '@/shell/topbar/testing'
import type { PublicView } from './index'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const VIEW = (fields: Partial<PublicView> = {}): PublicView => ({
  title: '見積もり',
  kind: 'doc',
  content: { type: 'text', text: '本文' },
  savedAt: '2026-11-24T07:40:00.000Z',
  expiresAt: null,
  notice: 'unverified_user_content',
  ...fields,
})

const REASONS = ['spam', 'phishing', 'malware', 'sexual', 'violence', 'harassment', 'illegal', 'copyright', 'other']

describe('通報する（TK-4）', () => {
  test('答えに reporting が無い（OSS 版）なら、ボタンを出さない', async () => {
    await renderFrame(frameServer({ publicView: VIEW() }), '/s#tok_abc')
    expect(await screen.findByRole('heading', { level: 1, name: '見積もり' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '通報する' })).toBeNull()
  })

  test('理由を選んで送る。印はヘッダーだけ。送った後は「受け付けました」', async () => {
    const server = frameServer({ publicView: VIEW({ reporting: { reasons: REASONS } }) })
    await renderFrame(server, '/s#tok_abc')
    fireEvent.click(await screen.findByRole('button', { name: '通報する' }))
    const dialog = await screen.findByRole('dialog', { name: 'この公開を通報する' })
    // 理由を選ばずに送ると、選ぶように言う（送らない）。
    fireEvent.click(within(dialog).getByRole('button', { name: '送る' }))
    expect(await within(dialog).findByText('理由を選んでください。')).toBeTruthy()
    expect(server.store.reports ?? []).toHaveLength(0)
    expect(within(dialog).getAllByRole('radio')).toHaveLength(REASONS.length)
    fireEvent.click(within(dialog).getByRole('radio', { name: 'なりすまし・詐欺' }))
    fireEvent.change(within(dialog).getByLabelText('書き添え（任意。1000字まで）'), { target: { value: '偽の銀行' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '送る' }))
    expect(await within(dialog).findByText('通報を受け付けました。ありがとうございます。')).toBeTruthy()
    expect(server.store.reports).toEqual([{ token: 'tok_abc', body: { reason: 'phishing', note: '偽の銀行' } }])
    for (const c of server.calls) expect(c.path).not.toContain('tok_abc')
  })

  test('回数の上限（429）は、その旨を出す。知らない理由は並べない', async () => {
    const server = frameServer({
      publicView: VIEW({ reporting: { reasons: ['spam', 'made-up'] } }),
      reportAnswer: 429,
    })
    await renderFrame(server, '/s#tok_abc')
    fireEvent.click(await screen.findByRole('button', { name: '通報する' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('radio', { name: '迷惑・宣伝' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '送る' }))
    expect(await within(dialog).findByText('短い間に送りすぎています。しばらくしてから、もう一度。')).toBeTruthy()
  })

  test('運営の確認の印で開いた画面は、帯を出し、通報を出さない', async () => {
    await renderFrame(
      frameServer({ publicView: VIEW({ review: true, reporting: { reasons: REASONS } }) }),
      '/s#r.x.1.y',
    )
    expect(await screen.findByText(/運営の確認用に開いています/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '通報する' })).toBeNull()
  })

  test('英語でも出る', async () => {
    setLocale('en')
    await renderFrame(frameServer({ publicView: VIEW({ reporting: { reasons: REASONS } }) }), '/s#tok_abc')
    fireEvent.click(await screen.findByRole('button', { name: 'Report' }))
    expect(await screen.findByRole('dialog', { name: 'Report this public page' })).toBeTruthy()
  })
})

describe('運営が止めたリンク（TK-4）', () => {
  test('「この公開は止まっています」と出す（ほかの理由の「使えません」と分ける）', async () => {
    await renderFrame(frameServer({ publicView: VIEW(), publicHeld: true }), '/s#tok_abc')
    expect(await screen.findByRole('heading', { level: 1, name: 'この公開は止まっています' })).toBeTruthy()
    expect(screen.queryByText('見積もり')).toBeNull()
  })

  test('古い形のリンクでも', async () => {
    await renderFrame(frameServer({ publicView: VIEW(), publicHeld: true }), '/s/tok_abc')
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'この公開は止まっています' })).toBeTruthy(),
    )
  })
})
