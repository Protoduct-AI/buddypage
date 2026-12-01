// 文書の画像（T2a-7）: URL の作り方、送る前の確かめ、断られた理由、公開リンクの画面の画像。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { setLocale } from '@/i18n'
import { PublicBlocks } from '@/shell/public/blocks'
import { type LinkRef, type PublicView, publicImageSource } from '@/shell/public'
import {
  IMAGE_MAX_BYTES,
  altFromName,
  attachmentUrl,
  checkImageFile,
  imageProblemText,
  problemOf,
  publicAttachmentUrl,
} from './images'

beforeEach(() => setLocale('ja'))

const A = '0123456789abcdef0123456789abcdef'

describe('image URLs come only from the attachment ID', () => {
  test('the document’s own attachment route; the public link’s attachment route', () => {
    expect(attachmentUrl('doc-1', A.toUpperCase())).toBe(`/api/artifacts/doc-1/attachments/${A}`)
    expect(publicAttachmentUrl('tok_ab-C', A)).toBe(`/s/tok_ab-C/attachments/${A}`)
  })
  test('anything else gives no URL (outside URLs, UUIDs, script)', () => {
    for (const bad of [
      'https://tracker.example/a.png',
      'javascript:alert(1)',
      '01234567-89ab-cdef-0123-456789abcdef',
      '',
    ]) {
      expect(attachmentUrl('doc-1', bad)).toBe(null)
      expect(publicAttachmentUrl('tok', bad)).toBe(null)
    }
  })
})

describe('checking before sending', () => {
  const file = (type: string, size = 10) => new File([new Uint8Array(size)], 'x', { type })
  test('PNG, JPEG, GIF, WebP and AVIF pass; SVG, HTML and unknown types do not', () => {
    for (const ok of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']) {
      expect(checkImageFile(file(ok))).toBe(null)
    }
    for (const bad of ['image/svg+xml', 'text/html', '', 'application/pdf'])
      expect(checkImageFile(file(bad))).toBe('unsupported')
  })
  test('too large and empty files are stopped', () => {
    expect(checkImageFile(file('image/png', IMAGE_MAX_BYTES + 1))).toBe('tooLarge')
    expect(checkImageFile(file('image/png', 0))).toBe('unsupported')
  })
  test('the server’s refusals map to words', () => {
    expect(problemOf(413, null)).toBe('tooLarge')
    expect(problemOf(415, 'unsupported_media_type')).toBe('unsupported')
    expect(problemOf(422, 'too_many_attachments')).toBe('tooMany')
    expect(problemOf(422, 'not_a_document')).toBe('unsupported')
    expect(problemOf(403, 'role_too_low')).toBe('forbidden')
    expect(problemOf(404, 'not_found')).toBe('gone')
    expect(problemOf(503, 'attachment_unavailable')).toBe('failed')
    expect(imageProblemText('tooLarge')).toContain('10 MiB')
    expect(imageProblemText('unsupported')).toContain('SVG')
  })
  test('the alt text starts from the file name without its extension', () => {
    expect(altFromName('会議のホワイトボード.png')).toBe('会議のホワイトボード')
    expect(altFromName('photo')).toBe('photo')
  })
})

describe('public link page images (only from the signed paths in the answer. T2b-8)', () => {
  const nodes = [
    { type: 'paragraph', content: [{ type: 'text', text: '前' }] },
    { type: 'image', attrs: { attachment: A, alt: '図1' } },
    { type: 'image', attrs: { attachment: 'https://tracker.example/pixel.png', alt: '追跡' } },
    { type: 'image', attrs: { attachment: A, alt: '図2', src: 'https://tracker.example/x.png' } },
  ]
  const SIGNED = '/s/~/f/v1.0a1b2c3d.AAAAAAAAAAAAAAAA.BBBBBBBB'
  const view = (files?: Record<string, string>): PublicView => ({
    title: 't',
    kind: 'doc',
    content: { type: 'text', text: '', blocks: nodes },
    ...(files === undefined ? {} : { files, filesExpireAt: null }),
    savedAt: '2026-11-20T00:00:00.000Z',
    expiresAt: null,
    notice: 'unverified_user_content',
  })
  const hash: LinkRef = { form: 'hash', token: 'tok_1' }
  const path: LinkRef = { form: 'path', token: 'tok_1' }

  test('an image of the version shows from its signed path; nothing loads from outside URLs', () => {
    // 描いたままの形を見る（happy-dom は画像を読もうとして、すぐ失敗の出来事を起こすため、静かに描く）。
    const container = document.createElement('div')
    const source = publicImageSource(view({ [A]: SIGNED }), hash)
    container.innerHTML = renderToStaticMarkup(<PublicBlocks nodes={nodes} imageUrl={source} />)
    const imgs = [...container.querySelectorAll('img')]
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual([SIGNED, SIGNED])
    expect(imgs.map((i) => i.getAttribute('alt'))).toEqual(['図1', '図2'])
    expect(imgs[0]!.getAttribute('referrerpolicy')).toBe('no-referrer')
    // 外の URL を指す画像は、代替の文字だけ（決まりに合わない属性は落とす）。
    expect(container.textContent).toContain('［画像: 追跡］')
    expect(container.querySelector('img[src^="https:"]') === null).toBe(true)
    expect(container.innerHTML).not.toContain('tok_1')
  })

  test('the new form never puts the token in an image path; the answer’s paths must be signed paths', () => {
    // 署名の道が無い画像は描かない（印の道に落とさない）。
    expect(publicImageSource(view({}), hash)(A)).toBeNull()
    expect(publicImageSource(view(), hash)(A)).toBeNull()
    // 答えの中の、署名の道でない URL は使わない。
    for (const bad of [
      'https://tracker.example/x.png',
      '/s/tok_1/attachments/x',
      '//evil.example/s/~/f/x',
      '/s/~/f/a b',
    ]) {
      expect(publicImageSource(view({ [A]: bad }), hash)(A)).toBeNull()
    }
    // ID の形が違えば描かない。
    expect(publicImageSource(view({ [A]: SIGNED }), hash)('../../x')).toBeNull()
    // 継承した名前（__proto__ など）は引かない。
    expect(publicImageSource(view({}), hash)('constructor'.padEnd(32, '0'))).toBeNull()
  })

  test('old links use their signed paths too; only when the answer has no files at all, the token path', () => {
    expect(publicImageSource(view({ [A]: SIGNED }), path)(A)).toBe(SIGNED)
    expect(publicImageSource(view({}), path)(A)).toBeNull()
    expect(publicImageSource(view(), path)(A)).toBe(`/s/tok_1/attachments/${A}`)
  })

  test('a failed load falls back to the alt text; without a source only the alt text shows', () => {
    const { container } = render(
      <PublicBlocks nodes={nodes.slice(1, 2)} imageUrl={publicImageSource(view({ [A]: SIGNED }), hash)} />,
    )
    const img = container.querySelector('img')
    if (img) fireEvent.error(img)
    expect(container.querySelector('img') === null).toBe(true)
    expect(container.textContent).toBe('［画像: 図1］')
    const bare = render(<PublicBlocks nodes={nodes.slice(1, 2)} />)
    expect(bare.container.querySelector('img') === null).toBe(true)
  })

  test('a broken image comes back when its path changes (after the answer is read again. review 1-3)', async () => {
    let path = SIGNED
    const failed: number[] = []
    const draw = () => (
      <PublicBlocks nodes={nodes.slice(1, 2)} imageUrl={() => path} onImageError={() => failed.push(1)} />
    )
    const { container, rerender } = render(draw())
    const img = container.querySelector('img')
    if (img) fireEvent.error(img)
    expect(container.querySelector('img') === null).toBe(true)
    expect(failed.length).toBeGreaterThanOrEqual(1)
    // 道が新しくなると、画像をもう一度描く（happy-dom は、描いた画像もすぐ失敗にするので、読みに行った回数で見る。
    // 前の作り（壊れたら true のまま）では、画像を描かないので、回数は増えない）。
    const before = failed.length
    path = `${SIGNED}x`
    rerender(draw())
    await waitFor(() => expect(failed.length).toBeGreaterThan(before))
  })
})
