// 知らせの形（SPEC v07 4.1）。枠から来るものは、全部「信用しないデータ」。
import { describe, expect, test } from 'bun:test'
import {
  LIMITS,
  NONCE_PATTERN,
  newNonce,
  parseFrameMessage,
  renderMessage,
  runnerUrl,
  safeLink,
  truncate,
  utf8Length,
} from '../src/protocol'

const N = '0123456789abcdef0123456789abcdef'

describe('印と URL', () => {
  test('newNonce は 32 字の小文字の 16 進で、毎回違う', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const n = newNonce()
      expect(n).toMatch(NONCE_PATTERN)
      seen.add(n)
    }
    expect(seen.size).toBe(200)
  })
  test('runnerUrl は、印を # の後ろに置く（依頼に載らない）', () => {
    expect(runnerUrl('https://c.example.net', N)).toBe(`https://c.example.net/runner.html#${N}`)
  })
  test('runnerUrl は、形の違う印とオリジンでないものを断る', () => {
    expect(() => runnerUrl('https://c.example.net', 'abc')).toThrow()
    expect(() => runnerUrl('https://c.example.net', N.toUpperCase())).toThrow()
    expect(() => runnerUrl('https://c.example.net/', N)).toThrow()
    expect(() => runnerUrl('https://c.example.net/x', N)).toThrow()
  })
})

describe('renderMessage（本体 → 枠）', () => {
  test('形とソースを入れる', () => {
    expect(renderMessage(N, 'svg', '<svg/>')).toEqual({ type: 'render', nonce: N, format: 'svg', source: '<svg/>' })
  })
  test('知らない形・1 MiB を越えるソース・文字でないソースを断る', () => {
    expect(() => renderMessage(N, 'pdf' as never, '')).toThrow()
    expect(() => renderMessage(N, 'html', 'a'.repeat(LIMITS.sourceBytes + 1))).toThrow()
    expect(() => renderMessage(N, 'html', 'あ'.repeat(Math.floor(LIMITS.sourceBytes / 3) + 1))).toThrow()
    expect(() => renderMessage(N, 'html', 1 as never)).toThrow()
    expect(renderMessage(N, 'html', 'a'.repeat(LIMITS.sourceBytes)).source.length).toBe(LIMITS.sourceBytes)
  })
})

describe('parseFrameMessage（枠 → 本体）', () => {
  test('4つの種類を、決まった欄だけの新しい値にする', () => {
    expect(parseFrameMessage({ type: 'ready', nonce: N, extra: '<b>' }, N)).toEqual({ type: 'ready', nonce: N })
    expect(parseFrameMessage({ type: 'rendered', nonce: N, height: 120.4 }, N)).toEqual({
      type: 'rendered',
      nonce: N,
      height: 120,
    })
    expect(parseFrameMessage({ type: 'error', nonce: N, message: '<img src=x onerror=1>' }, N)).toEqual({
      type: 'error',
      nonce: N,
      message: '<img src=x onerror=1>',
    })
    expect(parseFrameMessage({ type: 'open_link', nonce: N, url: 'https://example.org/a b' }, N)).toEqual({
      type: 'open_link',
      nonce: N,
      url: 'https://example.org/a%20b',
    })
  })
  test('印が違う・無いものを捨てる', () => {
    expect(parseFrameMessage({ type: 'ready' }, N)).toBeNull()
    expect(parseFrameMessage({ type: 'ready', nonce: N.replace('0', '1') }, N)).toBeNull()
    expect(parseFrameMessage({ type: 'ready', nonce: N }, 'short')).toBeNull()
  })
  test('知らない種類（render の偽物を含む）、オブジェクトでないものを捨てる', () => {
    for (const d of [
      { type: 'render', nonce: N, format: 'html', source: '' },
      { type: 'navigate', nonce: N },
      { type: 'READY', nonce: N },
      'ready',
      null,
      undefined,
      42,
      [{ type: 'ready', nonce: N }],
      new Date(),
      Object.assign(Object.create({ type: 'ready', nonce: N }), {}),
    ])
      expect(parseFrameMessage(d, N)).toBeNull()
  })
  test('プロトタイプから来た欄を読まない', () => {
    const proto = { message: 'from proto' }
    const d = Object.assign(Object.create(null), { type: 'error', nonce: N })
    Object.setPrototypeOf(d, null)
    expect(parseFrameMessage(d, N)).toBeNull()
    expect(parseFrameMessage(Object.assign(Object.create(proto), { type: 'error', nonce: N }), N)).toBeNull()
  })
  test('rendered: 有限の数だけ。0〜10万で止める', () => {
    for (const height of ['1', Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}])
      expect(parseFrameMessage({ type: 'rendered', nonce: N, height }, N)).toBeNull()
    expect(parseFrameMessage({ type: 'rendered', nonce: N, height: 1e9 }, N)).toMatchObject({
      height: LIMITS.maxHeight,
    })
    expect(parseFrameMessage({ type: 'rendered', nonce: N, height: -5 }, N)).toMatchObject({ height: 0 })
  })
  test('error: 文字だけ。2,000 字で切る（サロゲートを割らない）', () => {
    expect(parseFrameMessage({ type: 'error', nonce: N, message: 5 }, N)).toBeNull()
    expect(parseFrameMessage({ type: 'error', nonce: N, message: { toString: () => 'x' } }, N)).toBeNull()
    const big = parseFrameMessage({ type: 'error', nonce: N, message: 'x'.repeat(5_000_000) }, N)
    expect(big?.type === 'error' && big.message.length).toBe(LIMITS.errorChars)
    const emoji = parseFrameMessage({ type: 'error', nonce: N, message: `${'a'.repeat(1999)}😀` }, N)
    expect(emoji?.type === 'error' && emoji.message).toBe('a'.repeat(1999))
  })
  test('open_link: http・https だけ', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<b>',
      'blob:https://x/1',
      'file:///etc/passwd',
      'ftp://example.org',
      'https://user:pw@example.org',
      'https://user@example.org',
      '//example.org',
      '/relative',
      'not a url',
      `https://example.org/${'a'.repeat(LIMITS.linkChars)}`,
      42,
      null,
    ])
      expect(parseFrameMessage({ type: 'open_link', nonce: N, url }, N)).toBeNull()
    expect(parseFrameMessage({ type: 'open_link', nonce: N, url: 'HTTP://Example.ORG' }, N)).toMatchObject({
      url: 'http://example.org/',
    })
  })
})

describe('小さな道具', () => {
  test('safeLink', () => {
    expect(safeLink('https://example.org/x?y#z')).toBe('https://example.org/x?y#z')
    expect(safeLink(' javascript:1')).toBeNull()
  })
  test('truncate', () => {
    expect(truncate('abc', 5)).toBe('abc')
    expect(truncate('abcdef', 3)).toBe('abc')
  })
  test('utf8Length は TextEncoder と同じ', () => {
    for (const s of ['', 'abc', 'あいう', '😀', 'a\ud800b', '\udc00', 'é漢😀x'])
      expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length)
  })
})

describe('図の絵（T2b-12）', () => {
  test('renderMessage: 絵の返事は mermaid だけ。色の組は2つだけ', () => {
    expect(renderMessage(N, 'mermaid', 'A', { reply: 'image', theme: 'dark' })).toEqual({
      type: 'render',
      nonce: N,
      format: 'mermaid',
      source: 'A',
      reply: 'image',
      theme: 'dark',
    })
    expect(renderMessage(N, 'mermaid', 'A')).toEqual({ type: 'render', nonce: N, format: 'mermaid', source: 'A' })
    expect(() => renderMessage(N, 'html', 'A', { reply: 'image' })).toThrow()
    expect(() => renderMessage(N, 'mermaid', 'A', { theme: 'blue' as never })).toThrow()
    expect(() => renderMessage(N, 'mermaid', 'A', { reply: 'svg' as never })).toThrow()
  })
  test('image: 文字で <svg から、大きさは 1〜10万。決まった欄だけを写す', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    expect(parseFrameMessage({ type: 'image', nonce: N, svg, width: 10.4, height: 20, extra: 1 }, N)).toEqual({
      type: 'image',
      nonce: N,
      svg,
      width: 10,
      height: 20,
    })
    expect(parseFrameMessage({ type: 'image', nonce: N, svg: '\n <svg>', width: 1, height: 1 }, N)?.type).toBe('image')
  })
  test.each([
    ['印が違う', { type: 'image', nonce: 'f'.repeat(32), svg: '<svg/>', width: 1, height: 1 }],
    ['文字でない', { type: 'image', nonce: N, svg: ['<svg/>'], width: 1, height: 1 }],
    ['svg で始まらない（HTML）', { type: 'image', nonce: N, svg: '<html><svg/>', width: 1, height: 1 }],
    ['svg で始まらない（svgx）', { type: 'image', nonce: N, svg: '<svgx/>', width: 1, height: 1 }],
    ['大きすぎる', { type: 'image', nonce: N, svg: `<svg>${'a'.repeat(LIMITS.imageChars)}`, width: 1, height: 1 }],
    ['幅が 0', { type: 'image', nonce: N, svg: '<svg/>', width: 0, height: 1 }],
    ['高さが NaN', { type: 'image', nonce: N, svg: '<svg/>', width: 1, height: Number.NaN }],
    ['幅が大きすぎる', { type: 'image', nonce: N, svg: '<svg/>', width: LIMITS.maxHeight + 1, height: 1 }],
    ['幅が文字', { type: 'image', nonce: N, svg: '<svg/>', width: '10', height: 1 }],
  ])('image を捨てる: %s', (_, msg) => {
    expect(parseFrameMessage(msg, N)).toBeNull()
  })
  test('image: プロトタイプから来た欄は読まない', () => {
    const proto = { svg: '<svg/>', width: 1, height: 1 }
    const msg = Object.assign(Object.create(proto), { type: 'image', nonce: N })
    expect(parseFrameMessage(msg, N)).toBeNull()
  })
})
