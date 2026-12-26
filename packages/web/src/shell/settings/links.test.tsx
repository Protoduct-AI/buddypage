// 設定の画面の、配置の外へのリンク（差し込み口 `links`。クラウド版の公式 LINE・Discord）。
// OSS 版（差し込みなし）は何も出さない。href は https だけ通す。
import { describe, expect, test } from 'bun:test'
import { render, screen, waitFor } from '@testing-library/react'
import type { LoginConfig } from '@/lib/login'
import type { WebLinksSection, WebLinksSlot } from '@/slots'
import { LinksSection, safeExternalHref } from './links'

const config = async (): Promise<LoginConfig> => ({ loginProvider: 'example' })
const slotOf = (section: WebLinksSection | null): WebLinksSlot => ({ settings: () => section })
const SECTION: WebLinksSection = {
  title: 'お知らせとコミュニティ',
  lead: '説明',
  newTab: '新しいタブで開きます',
  links: [
    { label: 'お知らせ（LINE）', href: 'https://lin.ee/x' },
    { label: 'コミュニティ（Discord）', href: 'https://discord.gg/y' },
  ],
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('LinksSection', () => {
  test('設定あり: 見出しと、新しいタブで開く外のリンク（noopener noreferrer）', async () => {
    render(<LinksSection slot={slotOf(SECTION)} config={config} />)
    expect(await screen.findByRole('heading', { name: 'お知らせとコミュニティ' })).toBeTruthy()
    const line = screen.getByRole('link', { name: /お知らせ（LINE）/ })
    expect(line.getAttribute('href')).toBe('https://lin.ee/x')
    expect(line.getAttribute('target')).toBe('_blank')
    expect(line.getAttribute('rel')).toBe('noopener noreferrer')
    expect(line.textContent).toContain('新しいタブで開きます')
    expect(screen.getByRole('link', { name: /コミュニティ（Discord）/ }).getAttribute('href')).toBe(
      'https://discord.gg/y',
    )
  })

  test('設定なし（OSS 版＝差し込みなし、または null）: 何も出さない', async () => {
    const { container, unmount } = render(<LinksSection config={config} />)
    await flush()
    expect(container.innerHTML).toBe('')
    unmount()
    const second = render(<LinksSection slot={slotOf(null)} config={config} />)
    await flush()
    expect(second.container.innerHTML).toBe('')
  })

  test('許さない URL: そのリンクを出さない。全部だめなら区切りごと出さない', async () => {
    const mixed = render(
      <LinksSection
        slot={slotOf({
          ...SECTION,
          links: [
            { label: 'a', href: 'javascript:alert(1)' },
            { label: 'b', href: 'http://lin.ee/x' },
            { label: 'c', href: 'https://discord.gg/ok' },
          ],
        })}
        config={config}
      />,
    )
    await waitFor(() => expect(mixed.container.querySelectorAll('a')).toHaveLength(1))
    expect(mixed.container.querySelector('a')?.getAttribute('href')).toBe('https://discord.gg/ok')
    mixed.unmount()
    const none = render(
      <LinksSection slot={slotOf({ ...SECTION, links: [{ label: 'x', href: 'data:text/html,x' }] })} config={config} />,
    )
    await flush()
    expect(none.container.innerHTML).toBe('')
  })

  test('設定を読めない・差し込みが投げる: 何も出さない', async () => {
    const failing = render(<LinksSection slot={slotOf(SECTION)} config={() => Promise.reject(new Error('x'))} />)
    await flush()
    expect(failing.container.innerHTML).toBe('')
    failing.unmount()
    const throwing: WebLinksSlot = {
      settings: () => {
        throw new Error('boom')
      },
    }
    const thrown = render(<LinksSection slot={throwing} config={config} />)
    await flush()
    expect(thrown.container.innerHTML).toBe('')
  })

  test('safeExternalHref', () => {
    expect(safeExternalHref('https://lin.ee/x')).toBe('https://lin.ee/x')
    for (const bad of ['http://x.test', 'javascript:x', 'https://u:p@x.test', '/settings', '', 1, null])
      expect(safeExternalHref(bad)).toBeNull()
  })
})
