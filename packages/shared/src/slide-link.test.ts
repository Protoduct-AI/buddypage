// リンクの決まりが、枠の掃除（packages/content の `safeSlideLink`）と、本体がソースに入れる側（ここ）で同じであることを、
// 同じ表で確かめる（SPEC_slides_ext_v03 8.5 の 6）。添付の ID の形も照らす。

import { describe, expect, test } from 'bun:test'
import {
  ATTACHMENT_ID as FRAME_ATTACHMENT_ID,
  SLIDE_LIMITS,
  safeSlideLink as frameSafeSlideLink,
} from '../../content/src/slide/protocol'
import { isAttachmentSrc, SLIDE_ATTACHMENT_ID, SLIDE_LINK_MAX, safeSlideLink } from './slide-link'

const LINKS: Array<[string, string | null]> = [
  ['https://ex.com', 'https://ex.com/'],
  ['http://ex.com/a?b=c#d', 'http://ex.com/a?b=c#d'],
  ['HTTPS://EX.COM/A', 'https://ex.com/A'],
  ['mailto:a@example.com', 'mailto:a@example.com'],
  ['https://ex.com/?q="<x>"', 'https://ex.com/?q=%22%3Cx%3E%22'],
  ['javascript:alert(1)', null],
  ['JavaScript:alert(1)', null],
  [' javascript:alert(1)', null],
  ['java\tscript:alert(1)', null],
  ['data:text/html,<script>x</script>', null],
  ['vbscript:x', null],
  ['file:///etc/passwd', null],
  ['ftp://ex.com/', null],
  ['https://u:p@example.com/', null],
  ['https://u@example.com/', null],
  ['//ex.com/', null],
  ['/x', null],
  ['#a', null],
  ['', null],
  [`https://ex.com/${'a'.repeat(SLIDE_LINK_MAX)}`, null],
  [`https://ex.com/${'a'.repeat(SLIDE_LINK_MAX - 'https://ex.com/'.length)}`, `https://ex.com/${'a'.repeat(2033)}`],
]

describe('slide-link', () => {
  test('上限は枠と同じ', () => {
    expect(SLIDE_LINK_MAX).toBe(SLIDE_LIMITS.linkChars)
  })

  test.each(LINKS)('%p', (raw, want) => {
    expect(safeSlideLink(raw)).toBe(want)
    expect(frameSafeSlideLink(raw)).toBe(want)
  })

  test('添付の ID の形は枠と同じ。src は attachment: + ID だけ', () => {
    expect(SLIDE_ATTACHMENT_ID.source).toBe(FRAME_ATTACHMENT_ID.source)
    expect(isAttachmentSrc(`attachment:${'a'.repeat(32)}`)).toBe(true)
    expect(isAttachmentSrc('attachment:01234567-89ab-cdef-0123-456789abcdef')).toBe(true)
    for (const v of [
      'https://ex.com/a.png',
      'attachment:',
      `attachment:${'A'.repeat(32)}`,
      `attachment:${'a'.repeat(31)}`,
      `attachment:${'a'.repeat(32)}/x`,
      `ATTACHMENT:${'a'.repeat(32)}`,
      `javascript:${'a'.repeat(32)}`,
    ])
      expect(isAttachmentSrc(v)).toBe(false)
  })
})
