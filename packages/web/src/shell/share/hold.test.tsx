// TK-4: 運営に止められた持ち主へ、共有の窓で理由と申し立ての宛先を出す（SPEC 7.4「止められた人には、理由と、申し立ての宛先」）。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, press, renderFrame } from '@/shell/topbar/testing'
import type { ShareItem } from './api'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const linkShare = (fields: Partial<ShareItem> = {}): ShareItem => ({
  id: 's-link',
  subject: { type: 'link' },
  role: 'viewer',
  version: 'latest',
  expiresAt: null,
  state: 'active',
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
  ...fields,
})

async function openShare() {
  await screen.findByText('doc body')
  await press(() => fireEvent.click(screen.getByRole('button', { name: '共有' })))
  return screen.findByRole('dialog', { name: '共有' })
}

describe('運営の止めの知らせ（TK-4）', () => {
  test('凍らせたもの: 理由と「申し立てる」のリンク（宛先はそのまま）', async () => {
    await renderFrame(frameServer({ shareHold: { reason: 'phishing', appeal: 'mailto:appeals@example.com' } }))
    const dialog = await openShare()
    const note = await within(dialog).findByText(
      /サービスの運営が、この共有と公開を止めています（理由: なりすまし・詐欺）/,
    )
    expect(note).toBeTruthy()
    const appeal = within(dialog).getByRole('link', { name: '申し立てる' })
    expect(appeal.getAttribute('href')).toBe('mailto:appeals@example.com')
    expect(appeal.getAttribute('rel')).toContain('noopener')
  })

  test('宛先が無い・危ない形なら、リンクにせず「サポートに連絡」と出す', async () => {
    await renderFrame(frameServer({ shareHold: { reason: 'spam', appeal: 'javascript:alert(1)' } }))
    const dialog = await openShare()
    expect(await within(dialog).findByText('申し立ては、サポートに連絡してください。')).toBeTruthy()
    expect(within(dialog).queryByRole('link', { name: '申し立てる' })).toBeNull()
  })

  test('リンクだけを止めたとき: そのリンクの理由を出す', async () => {
    await renderFrame(
      frameServer({
        shares: [linkShare({ state: 'paused', pausedBy: 'ops', linkHold: { reason: 'malware', appeal: null } })],
      }),
    )
    const dialog = await openShare()
    expect(await within(dialog).findByText(/理由: 悪意のあるコード/)).toBeTruthy()
  })

  test('止めが無ければ、何も出さない', async () => {
    await renderFrame(frameServer())
    const dialog = await openShare()
    expect(within(dialog).queryByText(/サービスの運営/)).toBeNull()
  })
})
