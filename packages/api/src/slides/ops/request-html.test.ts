// TG-3 レビュー2: 1回の依頼の大きさ（HTML と CSS の合計 4 MiB、CSS 64 KiB、1枚 256 KiB）を、道具の前で断る。部屋の検査が後ろで
// 止めるが、二重の守りの前の段を確かめる。
import { describe, expect, test } from 'bun:test'
import { MAX_DECK_CSS_BYTES, MAX_DECK_HTML_BYTES, MAX_HTML_BYTES } from '@app/slides'
import { htmlSlidesEnabled, SLIDES_RULES, SLIDES_RULES_TARGET } from '@app/shared'
import { readCreate as readCreateGated, readSlidesOps as readSlidesOpsGated } from './request'

// 大きさの確かめは、HTML を開けた部屋（版 4）のもの（M2）。
const readSlidesOps = (raw: unknown) => readSlidesOpsGated(raw, true)
const readCreate = (raw: unknown) => readCreateGated(raw, true)

const reasons = (r: unknown) => ((r as { problems?: { reason: string }[] }).problems ?? []).map((p) => p.reason)

describe('request size limits before the room', () => {
  test('one slide source over 256 KiB is too_long; exactly the limit is accepted', () => {
    expect(
      reasons(readSlidesOps([{ op: 'set_html', slide: 'lAAAAAAAAAA', html: 'a'.repeat(MAX_HTML_BYTES + 1) }])),
    ).toEqual(['too_long'])
    expect(
      reasons(readSlidesOps([{ op: 'set_html', slide: 'lAAAAAAAAAA', html: 'a'.repeat(MAX_HTML_BYTES) }])),
    ).toEqual([])
  })

  test('the deck CSS over 64 KiB is too_long (edit and create)', () => {
    expect(reasons(readSlidesOps([{ op: 'set_css', css: 'a'.repeat(MAX_DECK_CSS_BYTES + 1) }]))).toEqual(['too_long'])
    expect(reasons(readSlidesOps([{ op: 'set_css', css: 'a'.repeat(MAX_DECK_CSS_BYTES) }]))).toEqual([])
    expect(reasons(readCreate({ slides: [], css: 'a'.repeat(MAX_DECK_CSS_BYTES + 1) }))).toEqual(['too_long'])
  })

  test('HTML and CSS in one request over 4 MiB in total is too_long (edit and create, CSS counted)', () => {
    const big = 'a'.repeat(MAX_HTML_BYTES - 10)
    const n = Math.ceil(MAX_DECK_HTML_BYTES / big.length) + 1
    const ops = Array.from({ length: n }, () => ({ op: 'add_slide', layout: 'html', html: big }))
    expect(reasons(readSlidesOps(ops))).toContain('too_long')
    const slides = Array.from({ length: n - 2 }, () => ({ layout: 'html', html: big }))
    const css = 'b'.repeat(MAX_DECK_CSS_BYTES)
    const under = readCreate({ slides, css })
    const total = (n - 2) * big.length + css.length
    expect(reasons(under)).toEqual(total > MAX_DECK_HTML_BYTES ? ['too_long'] : [])
    const justOver = Math.floor((MAX_DECK_HTML_BYTES - css.length) / big.length) + 1
    expect(reasons(readCreate({ slides: slides.slice(0, justOver), css }))).toEqual(['too_long'])
    expect(reasons(readCreate({ slides: slides.slice(0, justOver - 1), css }))).toEqual([])
  })
})

describe('M2: HTML slides, the theme and shared CSS are refused before rules version 4 (html_not_enabled)', () => {
  test('one function decides: version 4 opens (production from M3), version 3 (notes) does not', () => {
    // 5（html_only）は名前だけ（TJ-10）。行き先を 5 にするのは M4。
    expect(SLIDES_RULES).toEqual({ none: 1, deck: 2, notes: 3, html: 4, html_only: 5 })
    expect(SLIDES_RULES_TARGET).toBe(SLIDES_RULES.html)
    expect(htmlSlidesEnabled(SLIDES_RULES_TARGET)).toBe(true)
    expect(htmlSlidesEnabled(SLIDES_RULES.notes)).toBe(false)
    expect(htmlSlidesEnabled(SLIDES_RULES.html)).toBe(true)
  })

  const slide = 'lAAAAAAAAAA'
  const writes: [string, Record<string, unknown>][] = [
    ['add_slide html', { op: 'add_slide', layout: 'html', html: '<h1>A</h1>' }],
    ['add_slide html (no source)', { op: 'add_slide', layout: 'html' }],
    ['set_html', { op: 'set_html', slide, html: '<h1>A</h1>' }],
    ['replace_html', { op: 'replace_html', slide, find: 'A', replace: 'B' }],
    ['set_theme', { op: 'set_theme', theme: { space: 'roomy' } }],
    ['set_css', { op: 'set_css', css: 'h1{}' }],
    ['set_layout to html', { op: 'set_layout', slide, layout: 'html' }],
  ]
  for (const [name, op] of writes) {
    test(`edit: ${name} is refused with html_not_enabled while the gate is closed; open, it is not`, () => {
      const closed = readSlidesOpsGated([{ op: 'add_slide', layout: 'content' }, op], false)
      expect(reasons(closed)).toEqual(['html_not_enabled'])
      expect((closed as { problems: { op: number }[] }).problems[0]?.op).toBe(1)
      expect(reasons(readSlidesOpsGated([op], true))).not.toContain('html_not_enabled')
    })
  }

  test('create: an HTML slide, a theme or shared CSS is refused; layout slides with notes and chapters are not', () => {
    expect(reasons(readCreateGated({ slides: [{ layout: 'html', html: '<p>x</p>' }] }, false))).toEqual([
      'html_not_enabled',
    ])
    expect(reasons(readCreateGated({ slides: [], theme: { space: 'roomy' } }, false))).toEqual(['html_not_enabled'])
    expect(reasons(readCreateGated({ slides: [], css: 'p{}' }, false))).toEqual(['html_not_enabled'])
    expect(
      reasons(
        readCreateGated({ slides: [{ layout: 'content', slots: { title: 'A' }, notes: 'n', chapter: 'C' }] }, false),
      ),
    ).toEqual([])
  })

  test('layout operations are not touched by the gate', () => {
    const ops = [
      { op: 'add_slide', layout: 'content', slots: { title: 'A' }, notes: 'n', chapter: 'C' },
      { op: 'set_slot', slide, slot: 'title', markdown: 'B' },
      { op: 'set_notes', slide, markdown: 'm' },
      { op: 'set_chapter', slide, title: 'D' },
      { op: 'set_layout', slide, layout: 'section' },
    ]
    expect(reasons(readSlidesOpsGated(ops, false))).toEqual([])
  })
})
