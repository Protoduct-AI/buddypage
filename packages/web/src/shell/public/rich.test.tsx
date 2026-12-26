// 読むだけの描き方（公開リンクと前の版）の、囲み・キャプション・画像の横並び・表の中の画像（TE-4。SPEC_doc_rich_v01 S4）。
import { beforeEach, describe, expect, test } from 'bun:test'
import { render } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { PublicBlocks, type PublicNode } from './blocks'

beforeEach(() => setLocale('ja'))

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const C = 'c'.repeat(32)
const img = (attachment: string, extra: Record<string, unknown> = {}): PublicNode => ({
  type: 'image',
  attrs: { attachment, alt: `alt-${attachment[0]}`, ...extra },
})
const para = (text: string): PublicNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const url = (id: string) => `/img/${id}`

describe('public blocks', () => {
  test('a callout shows its kind name in the reader’s language, an aria-hidden icon and role=note', () => {
    const { container } = render(
      <PublicBlocks nodes={[{ type: 'callout', attrs: { kind: 'warning' }, content: [para('控えを取る')] }]} />,
    )
    const box = container.querySelector('.doc-callout')!
    expect(box.getAttribute('data-callout')).toBe('warning')
    expect(box.getAttribute('role')).toBe('note')
    expect(box.querySelector('.doc-callout-name')!.textContent).toBe('警告')
    expect(box.querySelector('.doc-callout-icon')!.getAttribute('aria-hidden')).toBe('true')
    expect(box.querySelector('.doc-callout-body')!.textContent).toBe('控えを取る')
    setLocale('en')
    const en = render(<PublicBlocks nodes={[{ type: 'callout', attrs: { kind: 'tip' }, content: [para('x')] }]} />)
    expect(en.container.querySelector('.doc-callout-name')!.textContent).toBe('Tip')
  })

  test('a bad kind is drawn as a note; the class never comes from the value', () => {
    const { container } = render(
      <PublicBlocks nodes={[{ type: 'callout', attrs: { kind: 'x" onclick="y' }, content: [para('a')] }]} />,
    )
    expect(container.querySelector('.doc-callout')!.getAttribute('data-callout')).toBe('note')
    expect(container.innerHTML).not.toContain('onclick')
  })

  test('a gallery uses its columns (auto when missing); one image is a plain image; empty draws nothing', () => {
    const { container } = render(
      <PublicBlocks
        imageUrl={url}
        nodes={[
          { type: 'gallery', attrs: { columns: 3 }, content: [img(A), img(B), img(C)] },
          { type: 'gallery', content: [img(A), img(B)] },
          { type: 'gallery', attrs: { columns: 4 }, content: [img(C)] },
          { type: 'gallery', content: [] },
        ]}
      />,
    )
    const galleries = [...container.querySelectorAll('.doc-gallery')]
    expect(galleries.map((g) => g.getAttribute('data-cols'))).toEqual(['3', '2'])
    expect(container.querySelectorAll('figure.doc-image')).toHaveLength(6)
    const body = container.querySelector('[data-slot="public-body"]')!
    expect(body.children).toHaveLength(3)
    expect(body.children[2]!.tagName).toBe('FIGURE')
  })

  test('a caption is drawn as text under the image (also when the image cannot be shown)', () => {
    const { container } = render(
      <PublicBlocks
        imageUrl={(id) => (id === A ? url(id) : null)}
        nodes={[img(A, { caption: '<b>説明</b>' }), img(B, { caption: '読めない画像の説明' })]}
      />,
    )
    const caps = [...container.querySelectorAll('figcaption.doc-image-caption')]
    expect(caps.map((c) => c.textContent)).toEqual(['<b>説明</b>', '読めない画像の説明'])
    expect(container.querySelector('figcaption b')).toBeNull()
  })

  test('images inside table cells are drawn inside the cell', () => {
    const { container } = render(
      <PublicBlocks
        imageUrl={url}
        nodes={[
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [{ type: 'tableCell', content: [para('前'), img(A, { caption: 'セル' }), para('後')] }],
              },
            ],
          },
        ]}
      />,
    )
    const td = container.querySelector('td')!
    // happy-dom は画像を読めず、代わりの文字になる（それでも、セルの中の figure として描く）。
    expect(td.querySelector('figure.doc-image')).not.toBeNull()
    expect(td.querySelector('figcaption')!.textContent).toBe('セル')
    expect([...td.children].map((c) => c.tagName)).toEqual(['P', 'FIGURE', 'P'])
  })
})
