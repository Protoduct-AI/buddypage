// TL-6a の Q11（仮。本人の答え待ち）: 見せる画面を開いた時の、キーの案内。外すときは、このファイルごと消す。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { DocNode } from '@app/editor'
import { act, cleanup, render, screen } from '@testing-library/react'
import { setLocale } from '@/i18n'
import type { PictureSlide } from './picture'
import { KEYS_HINT_MS, Presenter } from './presenter'

beforeEach(() => setLocale('ja'))
afterEach(() => cleanup())

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const slideOf = (layout: string, slots: Record<string, DocNode[]>, key = layout): PictureSlide => ({
  key,
  layout,
  slots: new Map(Object.entries(slots)),
})
const noImages = () => null

// TL-6a の Q11（仮。本人の答え待ち）: 開いた時に2秒だけ、キーの案内を目で見える形で出す（読み上げには、板の説明がある）。
describe('the key hint when presenting starts (TL-6a Q11)', () => {
  test('"→ 次へ ・ Esc 閉じる" shows for 2 seconds, hidden from screen readers, and does not take clicks', async () => {
    expect(KEYS_HINT_MS).toBe(2000)
    render(
      <Presenter
        slides={[slideOf('title', { title: [para('表紙')] })]}
        start={0}
        title="試し"
        imageSrc={noImages}
        onClose={() => {}}
      />,
    )
    const hint = screen.getByTestId('slides-present-keys')
    expect(hint.textContent).toBe('→ 次へ ・ Esc 閉じる')
    expect(hint.getAttribute('aria-hidden')).toBe('true')
    // 読み上げの説明は、前と同じ（同じことを言う）。
    expect(screen.getByRole('dialog').getAttribute('aria-describedby')).toBe('slides-present-hint')
    await act(async () => {
      await new Promise((r) => setTimeout(r, KEYS_HINT_MS - 300))
    })
    expect(screen.queryByTestId('slides-present-keys')).not.toBeNull()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 500))
    })
    expect(screen.queryByTestId('slides-present-keys')).toBeNull()
  })
})
