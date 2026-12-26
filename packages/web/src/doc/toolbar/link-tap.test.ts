import { describe, expect, test } from 'bun:test'
import { linkOf, shortHref } from './link-tap'

describe('スマホでリンクを押したときの吹き出し（2026-12-11）', () => {
  test('短いURL: https:// と末尾の / を落とし、mailto: は宛先だけにする', () => {
    expect(shortHref('https://example.com/')).toBe('example.com')
    expect(shortHref('http://example.com/a/b')).toBe('example.com/a/b')
    expect(shortHref('mailto:a@example.com')).toBe('a@example.com')
    expect(shortHref('/d/abc')).toBe('/d/abc')
  })

  test('押した所が本文の中のリンクのときだけ、そのリンクを返す', () => {
    const host = document.createElement('div')
    host.innerHTML = '<p>前 <a href="https://example.com"><strong>中</strong></a> 後</p>'
    document.body.append(host)
    const outside = document.createElement('a')
    outside.href = 'https://example.org'
    document.body.append(outside)
    try {
      const strong = host.querySelector('strong')
      const a = host.querySelector('a')
      expect(linkOf(strong, host)).toBe(a)
      expect(linkOf(host.querySelector('p'), host)).toBeNull()
      expect(linkOf(outside, host)).toBeNull()
      expect(linkOf(null, host)).toBeNull()
    } finally {
      host.remove()
      outside.remove()
    }
  })
})
