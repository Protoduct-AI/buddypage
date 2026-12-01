// 試作B test/core.test.ts の「URL の確かめ」。tel: は「通す」から「断る」に移した（SPEC v05: http、https、mailto、#）。
import { describe, expect, test } from 'bun:test'
import { linkRenderAttrs } from '../src/rules'
import { isSafeUrl, MAX_URL_LENGTH } from '../src/url'

describe('link URLs', () => {
  test('only http, https, mailto and in-document anchors (#…) pass', () => {
    for (const ok of [
      'https://example.com/a?b=1#c',
      'http://example.com',
      'HTTPS://EXAMPLE.COM/',
      'mailto:a@example.com',
      '#見出し',
      '#',
      ' https://example.com ',
      'https://例え.jp/パス',
    ]) {
      expect([ok, isSafeUrl(ok)]).toEqual([ok, true])
    }
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\u0001javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml;base64,AAAA',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'ftp://example.com/x',
      'tel:+81-3-1234-5678',
      'TEL:0312345678',
      'sms:+81312345678',
      'blob:https://example.com/x',
      '&#106;avascript:alert(1)',
      '/api/secret',
      '//evil.example.com/x',
      'example.com',
      'https:example.com',
      'https:///x',
      'https:/\\evil.example.com',
      'https://a.example/\u0000',
      'https://a.example/a\tb',
      'https://a.example/a\nb',
      'mailto:a@example.com\r\nBcc:x@example.com',
      'https://a.example/\u0085',
      '\u3000https://a.example',
      '\u00a0https://a.example',
      'https://a.example\u3000',
      'mailto:',
      '',
      null,
      undefined,
      42,
      { href: 'https://example.com' },
    ]) {
      expect([bad, isSafeUrl(bad)]).toEqual([bad, false])
    }
  })

  test('very long URLs are refused, not cut', () => {
    const base = 'https://example.com/'
    expect(isSafeUrl(base + 'a'.repeat(MAX_URL_LENGTH - base.length))).toBe(true)
    expect(isSafeUrl(base + 'a'.repeat(MAX_URL_LENGTH - base.length + 1))).toBe(false)
  })
})

describe('rendering links (SPEC v05 6章)', () => {
  test('outside links open in a new tab with rel="noopener noreferrer …"; anchors stay; unsafe links get no href', () => {
    for (const href of ['https://example.com/a', 'http://example.com', 'mailto:a@example.com']) {
      const attrs = linkRenderAttrs(href)
      expect(attrs).toEqual({ href, target: '_blank', rel: 'noopener noreferrer nofollow ugc' })
      expect(attrs.rel!.split(' ')).toEqual(expect.arrayContaining(['noopener', 'noreferrer']))
    }
    expect(linkRenderAttrs('#見出し')).toEqual({ href: '#見出し' })
    // The drawn href is the checked value (surrounding spaces removed); control characters never get an href.
    expect(linkRenderAttrs('  https://e.com/a  ')).toEqual({
      href: 'https://e.com/a',
      target: '_blank',
      rel: 'noopener noreferrer nofollow ugc',
    })
    expect(linkRenderAttrs(' \u0001https://e.com/')).toEqual({})
    expect(linkRenderAttrs('https://e.com', '題')).toEqual({
      title: '題',
      href: 'https://e.com',
      target: '_blank',
      rel: 'noopener noreferrer nofollow ugc',
    })
    for (const bad of ['javascript:alert(1)', 'tel:1', '/rel', null]) expect(linkRenderAttrs(bad)).toEqual({})
  })
})
