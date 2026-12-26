// TJ-6: 土台の CSS（starter-css.ts）、見本 11 個（templates/）、書いた直後の知らせ（html-lint.ts）。
import { describe, expect, test } from 'bun:test'
import {
  bpChartProblems,
  countBpCharts,
  inlineOutside,
  lintDeckCss,
  lintSlideHtml,
  MAX_DECK_CSS_BYTES,
  MAX_HTML_BYTES,
  MAX_SLIDE_TEXT_CHARS,
  SLIDE_TEMPLATE_NAMES,
  SLIDE_TEMPLATES,
  STARTER_CLASSES,
  STARTER_CSS,
  slideTemplate,
  smallFontSizes,
  utf8Bytes,
  visibleChars,
} from '../src'

// 他社・他の製品の名前（見本と土台の CSS に入れない。K9・S7）。名前は分けて書く（このファイル自身が引っかからないように）。
const OTHERS = [
  ['Anth', 'ropic'],
  ['Cla', 'ude'],
  ['Open', 'AI'],
  ['Goo', 'gle'],
  ['Micro', 'soft'],
  ['Power', 'Point'],
  ['Key', 'note'],
  ['Can', 'va'],
  ['Fig', 'ma'],
  ['Not', 'ion'],
  ['Gam', 'ma'],
  ['Pl', 'ivo'],
  ['gla', 'nce'],
  ['App', 'le'],
].map((p) => p.join(''))

const everything = [STARTER_CSS, ...SLIDE_TEMPLATES.flatMap((t) => [t.html, t.notes, t.use])]

describe('starter CSS and templates', () => {
  test('eleven templates in the documented order, the first six match the old layouts', () => {
    expect(SLIDE_TEMPLATES.map((t) => t.name)).toEqual([...SLIDE_TEMPLATE_NAMES])
    expect(SLIDE_TEMPLATES).toHaveLength(11)
    expect(SLIDE_TEMPLATE_NAMES.slice(0, 6)).toEqual(['title', 'section', 'bullets', 'two_column', 'image_text', 'kpi'])
    expect(slideTemplate('chart').html).toContain('<bp-chart')
  })

  test('no url(, @import, scripts, absolute positioning or outside names', () => {
    for (const text of everything) {
      expect(text).not.toMatch(/url\s*\(/i)
      expect(text).not.toMatch(/@import/i)
      expect(text).not.toMatch(/<script|javascript:|\son[a-z]+\s*=/i)
      expect(text).not.toMatch(/position\s*:\s*(absolute|fixed)/i)
      expect(text).not.toMatch(/https?:/i)
      for (const name of OTHERS) expect(text).not.toMatch(new RegExp(`\\b${name}\\b`, 'i'))
    }
  })

  test('colors come from the theme variables only', () => {
    expect(STARTER_CSS).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(STARTER_CSS).not.toMatch(/\brgba?\(|\bhsla?\(/i)
    for (const t of SLIDE_TEMPLATES) expect(t.html).not.toMatch(/style\s*=|#[0-9a-f]{6}\b/i)
  })

  test('every class the templates use is defined in the starter CSS', () => {
    const defined = new Set(STARTER_CLASSES)
    for (const cls of STARTER_CLASSES) expect(STARTER_CSS).toContain(`.${cls}`)
    for (const t of SLIDE_TEMPLATES) {
      for (const m of t.html.matchAll(/class="([^"]+)"/g))
        for (const c of (m[1] as string).split(/\s+/)) expect(defined.has(c as never)).toBe(true)
    }
  })

  test('sizes fit the limits and the lint has nothing to say', () => {
    expect(utf8Bytes(STARTER_CSS)).toBeLessThan(MAX_DECK_CSS_BYTES / 8)
    expect(lintDeckCss(STARTER_CSS)).toEqual([])
    for (const t of SLIDE_TEMPLATES) {
      expect(utf8Bytes(t.html)).toBeLessThan(MAX_HTML_BYTES)
      expect(lintSlideHtml(t.html)).toEqual([])
      expect(t.notes.length).toBeGreaterThan(0)
    }
  })

  test('the chart template draws (no <bp-chart> problems)', () => {
    const html = slideTemplate('chart').html
    expect(countBpCharts(html)).toBe(1)
    expect(bpChartProblems(html).problems).toEqual([])
  })
})

describe('html-lint', () => {
  test('small_text: px, pt, rem, the font shorthand, <style> and the SVG attribute', () => {
    expect(smallFontSizes('h1 { font-size: 12px }')).toHaveLength(1)
    expect(smallFontSizes('font-size:12pt')).toHaveLength(1) // 16 px
    expect(smallFontSizes('font-size:14pt')).toEqual([]) // 18.7 px
    expect(smallFontSizes('p{font-size:.75rem}')).toHaveLength(1)
    expect(smallFontSizes('p{font: 600 14px/1.2 sans-serif}')).toHaveLength(1)
    expect(smallFontSizes('p{font-size:18px; font: 20px sans-serif}')).toEqual([])
    expect(smallFontSizes('p{font-size:0.8em}')).toEqual([]) // em は親による
    expect(smallFontSizes('/* font-size: 10px */ p{font-size:24px}')).toEqual([])
    const issues = lintSlideHtml(
      '<style>.n{font-size:14px}</style><div class="slide"><p style="font-size:10px">a</p><svg><text font-size="11">b</text></svg></div>',
    )
    // <svg> の中は viewBox で拡大されうるので見ない（11 は数えない）。
    expect(issues).toEqual([expect.objectContaining({ kind: 'small_text', count: 2 })])
    expect(
      lintSlideHtml(
        '<svg viewBox="0 0 400 200" width="800"><text font-size="12" style="font-size:12px">a</text></svg>',
      ),
    ).toEqual([])
    expect(lintSlideHtml('<SVG><text font-size="12">a</text></SVG><p style="font-size:12px">b</p>')).toEqual([
      expect.objectContaining({ kind: 'small_text', count: 1 }),
    ])
  })

  test('a long source with many raw-text elements is read in linear time', () => {
    const many = '<style></style>'.repeat(17000)
    const started = performance.now()
    lintSlideHtml(many)
    lintSlideHtml(`${'<STYLE>a</Style>'.repeat(8000)}<p>x</p>`)
    expect(performance.now() - started).toBeLessThan(500)
    expect(visibleChars('<STYLE>abc</sTyLe><p>de</p>')).toBe(2)
  })

  test('outside: crosses the edge, but things hidden wholly outside are ignored', () => {
    expect(inlineOutside('left: 1200px; width: 200px')).toBe(true)
    expect(inlineOutside('left: -40px; width: 200px')).toBe(true)
    expect(inlineOutside('top: 700px; height: 40px')).toBe(true)
    expect(inlineOutside('width: 1400px')).toBe(true)
    expect(inlineOutside('left: -40px')).toBe(true)
    expect(inlineOutside('left: -2000px')).toBe(false)
    expect(inlineOutside('left: -300px; width: 200px')).toBe(false)
    expect(inlineOutside('left: 1280px; width: 200px')).toBe(false)
    expect(inlineOutside('left: 80px; top: 80px; width: 1120px; height: 560px')).toBe(false)
    expect(inlineOutside('left: 50%; width: 900px')).toBe(false)
    expect(lintSlideHtml('<div style="position:absolute; left:1100px; top:40px; width:400px">x</div>')).toEqual([
      expect.objectContaining({ kind: 'outside', count: 1 }),
    ])
    // static・relative の要素は縁からの座標ではないので見ない。
    expect(lintSlideHtml('<div style="left:1200px; width:200px">x</div>')).toEqual([])
  })

  test('too_much_text counts visible characters only', () => {
    const long = 'a'.repeat(MAX_SLIDE_TEXT_CHARS + 1)
    expect(lintSlideHtml(`<p>${long}</p>`)).toEqual([
      { kind: 'too_much_text', chars: MAX_SLIDE_TEXT_CHARS + 1, max: MAX_SLIDE_TEXT_CHARS },
    ])
    // <style>・<bp-chart>・注釈・空白は数えない。
    expect(
      lintSlideHtml(
        `<style>.x{content:"${long}"}</style><!-- ${long} --><bp-chart>\ntype: bar\n| a | b |\n|---|---|\n| ${long} | 1 |\n</bp-chart><p>a b\n c</p>`,
      ),
    ).toEqual([])
    expect(visibleChars('<p>a &amp; b</p>')).toBe(3)
  })

  test('duplicate_style: two style attributes on one opening tag', () => {
    expect(lintSlideHtml('<p style="color:red" class="a" style="translate: 4px 0">x</p><p style="a:b">y</p>')).toEqual([
      { kind: 'duplicate_style', count: 1 },
    ])
    // 引用符の中の `>` と `style=` は属性ではない。
    expect(lintSlideHtml('<p title="a > b style=x" style="color:red">x</p>')).toEqual([])
  })
})
