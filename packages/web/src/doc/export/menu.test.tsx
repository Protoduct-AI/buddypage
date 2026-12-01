// 書き出しの入口（上の帯の「…」。T2b-10）のテスト: だれに出るか、押せるのはいつか、押したら何が起きるか。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, press, renderFrame, withRole } from '@/shell/topbar/testing'
import { usePublishExportSource } from './index'
import { sampleDoc } from './testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const realClick = HTMLAnchorElement.prototype.click
afterEach(() => {
  HTMLAnchorElement.prototype.click = realClick
})

async function openMore() {
  await press(() => fireEvent.keyDown(screen.getByRole('button', { name: 'そのほかの操作' }), { key: 'Enter' }))
  return screen.findByRole('menu')
}

/** 文書の画面の代わりに、書き出す元を載せる。 */
function Publisher({ id }: { id: string }) {
  const doc = sampleDoc()
  usePublishExportSource(id, doc, '在庫しらべの報告')
  return null
}

const items = () => ['Markdown で書き出す', 'Word で書き出す', 'PDF に印刷する']

describe('書き出しの入口（上の帯の「…」）', () => {
  test('閲覧の人にも出る。部屋を読み終えるまでは押せない', async () => {
    await renderFrame(frameServer({ artifact: withRole('viewer') }))
    await screen.findByText('doc body')
    const menu = await openMore()
    for (const name of items()) {
      const item = await screen.findByRole('menuitem', { name })
      expect(item.getAttribute('aria-disabled')).toBe('true')
    }
    expect(menu.textContent).toContain('書き出す')
  })

  test('読み終えたら押せる。Word を押すと、ブラウザーの中で作って .docx を保存し、そう知らせる', async () => {
    const saved: { name: string; href: string }[] = []
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, href: this.href })
    }
    const server = frameServer({ artifact: withRole('commenter') })
    await renderFrame(server)
    await screen.findByText('doc body')
    const publisher = render(<Publisher id="d1" />)
    await openMore()
    const word = await screen.findByRole('menuitem', { name: 'Word で書き出す' })
    expect(word.getAttribute('aria-disabled')).toBeNull()
    await act(async () => {
      fireEvent.click(word)
    })
    await waitFor(() => expect(saved.length).toBe(1), { timeout: 5000 })
    expect(saved[0]!.name).toBe('在庫しらべの報告.docx')
    expect(saved[0]!.href.startsWith('blob:')).toBe(true)
    expect(await screen.findByText('書き出しました: 在庫しらべの報告.docx')).toBeTruthy()
    // 読みに行ったのは、同じオリジンの名前と画像の道だけ。
    const extra = server.calls.filter((c) => /\/people\?|\/attachments\//.test(c.path))
    expect(extra.length).toBeGreaterThan(0)
    for (const c of server.calls) expect(c.path.startsWith('/')).toBe(true)
    publisher.unmount()
  })

  test('ボードには出さない', async () => {
    await renderFrame(frameServer({ artifact: withRole('owner', { kind: 'board' }) }), '/b/d1')
    await screen.findByText('doc body')
    await openMore()
    for (const name of items()) expect(screen.queryByRole('menuitem', { name })).toBeNull()
  })
})
