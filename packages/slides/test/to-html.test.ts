// TJ-7: 型のスライド → HTML のスライド（to-html.ts・layout-css.ts。SPEC_slides_ext_v03 5.5）。
// 6 型 × 8 中身（helpers/to-html-cases.ts）で、文字の比べ・決まりの確かめ（部屋・html-lint・知らせ）が全部通るか。
// 見た目（箱 ±2px・折り返しの行の数）は e2e/slides-to-html-real.spec.ts。
import { describe, expect, test } from 'bun:test'
import { cssExternal, scanSlideHtml, slideHtmlTitle } from '@app/shared/html-runs'
import * as Y from 'yjs'
import { bpChartProblems, findBpCharts } from '../src/bp-chart'
import { checkDeck } from '../src/check'
import { setDeckCss } from '../src/html'
import { lintSlideHtml } from '../src/html-lint'
import { LAYOUT_CSS, LAYOUT_CSS_MARKER, withLayoutCss } from '../src/layout-css'
import { LAYOUTS, type SlotName } from '../src/layouts'
import { readSlotMarkdown } from '../src/markdown'
import { compareLayoutHtml, layoutLinkHref, layoutSlideToHtml, layoutToHtml } from '../src/to-html'
import { addSlide, createDeck, setChapter } from '../src/yjs'
import {
  caseInput,
  HIDDEN,
  SAMPLE_IMAGE_ID,
  shownSlotsOf,
  TO_HTML_CASES,
  TO_HTML_LAYOUTS,
} from './helpers/to-html-cases'

const md = (kind: 'line' | 'text' | 'image' | 'notes', s: string) => {
  const r = readSlotMarkdown(kind, s, 'stored')
  expect(r.problems).toEqual([])
  return r.nodes
}

describe('LAYOUT_CSS', () => {
  test('外の読み込み・url( が無く、2 KiB に収まる', () => {
    expect(cssExternal(LAYOUT_CSS)).toEqual([])
    expect(LAYOUT_CSS).not.toMatch(/url\(|@import|<\/?style|expression\(/i)
    expect(new TextEncoder().encode(LAYOUT_CSS).length).toBeLessThanOrEqual(2048)
  })

  test('withLayoutCss は1回だけ足す（2回目は同じ文字）', () => {
    const once = withLayoutCss('.x{color:red}')
    expect(once.startsWith('.x{color:red}\n')).toBe(true)
    expect(once).toContain(LAYOUT_CSS_MARKER)
    expect(withLayoutCss(once)).toBe(once)
    expect(withLayoutCss('')).toBe(`${LAYOUT_CSS_MARKER}\n${LAYOUT_CSS}\n`)
  })
})

describe('6 型 × 8 中身（合格の線の a と、決まり）', () => {
  for (const layout of TO_HTML_LAYOUTS) {
    for (const c of TO_HTML_CASES) {
      test(`${layout} / ${c}`, () => {
        const input = caseInput(layout, c)
        const html = layoutToHtml(input)

        // a. 文字・グラフ・画像の比べ
        const cmp = compareLayoutHtml(input, html)
        expect(cmp.problems).toEqual([])
        expect(cmp.ok).toBe(true)

        // 空の組（節の型は、全部空）
        if (c === 'empty' && layout === 'section') {
          expect(html).toBe('')
          return
        }
        expect(html.length).toBeGreaterThan(0)

        // 見せる欄だけ。欄1つ = 要素1つ。隠れた欄・空の欄は書かない
        const shown = shownSlotsOf(layout)
        const written = [...html.matchAll(/class="bp-l-box bp-l-([a-z0-9]+)"/g)].map((m) => m[1] as SlotName)
        for (const s of written) expect(shown).toContain(s)
        expect(new Set(written).size).toBe(written.length)
        for (const s of shown) {
          const nodes = input.slots[s] ?? []
          const empty = nodes.length === 0
          if (empty) expect(written).not.toContain(s)
        }
        if (c === 'hidden') expect(written).not.toContain(HIDDEN[layout].slot)
        if (c === 'empty') expect(written).toEqual(['title'])

        // 箱は absolute（体は relative。0b の決まり）、位置は型の表のまま
        for (const place of LAYOUTS[layout].slots) {
          if (!written.includes(place.slot)) continue
          const { x, y, w, h } = place.box
          expect(html).toContain(
            `class="bp-l-box bp-l-${place.slot}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px`,
          )
        }

        // 知らせ・確かめ
        const scan = scanSlideHtml(html, withLayoutCss(''))
        expect(scan.scripts).toBe(0)
        expect(scan.external).toBe(0)
        expect(html).not.toMatch(/url\(|@import|<script|\son[a-z]+\s*=/i)
        expect(bpChartProblems(html).problems).toEqual([])
        const lint = lintSlideHtml(html).filter((i) => !(c === 'overflow' && i.kind === 'too_much_text'))
        expect(lint).toEqual([])

        // 題は <h1>（HTML のスライドの題）
        if (written.includes('title')) expect(slideHtmlTitle(html).length).toBeGreaterThan(0)

        // 部屋の確かめ（決まりの版 4）
        const doc = new Y.Doc()
        createDeck(doc, [{ layout: 'html', html }])
        setDeckCss(doc, withLayoutCss(''))
        expect(checkDeck(doc, { html: true })).toEqual([])
      })
    }
  }
})

describe('中身の形', () => {
  test('グラフは <bp-chart>。大きさは欄の幅と高さから（今の描き方の上限と同じ）', () => {
    const html = layoutToHtml(caseInput('content', 'chart'))
    const [chart, ...rest] = findBpCharts(html)
    expect(rest).toEqual([])
    expect(chart?.attrs.w).toBe('1152')
    expect(chart?.attrs.h).toBe(String(Math.round(Math.min(1152 / 2, 496 * 0.6))))
    const two = layoutToHtml(caseInput('two_column', 'chart'))
    expect(findBpCharts(two)[0]?.attrs.w).toBe('560')
    expect(findBpCharts(two)[0]?.attrs.h).toBe('280')
  })

  test('表は見出しの行を thead、リストは入れ子のまま', () => {
    const t = layoutToHtml(caseInput('content', 'table'))
    expect(t).toContain('<table><thead><tr><th><p>地域</p></th>')
    expect(t).toContain('<tbody><tr><td><p>東日本</p></td>')
    const l = layoutToHtml(caseInput('content', 'list'))
    expect(l).toContain('<ul><li><p>国内</p><ul><li><p>東京</p></li>')
    expect(l).toContain('<ol><li><p>台湾</p></li><li><p>韓国</p></li></ol>')
  })

  test('画像は添付の ID と代替の文字。描けない画像の欄は書かない', () => {
    const html = layoutToHtml(caseInput('image_left', 'image'))
    expect(html).toContain(`<img class="bp-l-img" src="attachment:${SAMPLE_IMAGE_ID}" alt="新しい店の入り口">`)
    const none = layoutToHtml({
      layout: 'image_left',
      slots: { image: [{ type: 'image', attrs: { attachment: 'x' } }] },
    })
    expect(none).toBe('')
  })

  test('題・副題は1行にする（前の版の、段落が2つある欄。段落の間は空白）', () => {
    const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
    const input = {
      layout: 'title' as const,
      slots: { title: md('line', '四半期の振り返り'), subtitle: [p('2026年'), p('営業部')] },
    }
    const html = layoutToHtml(input)
    expect(html).toContain('>2026年 営業部</p>')
    expect(html).toMatch(
      /^<h1 class="bp-l-box bp-l-title" [^>]*font-weight:700;text-align:center">四半期の振り返り<\/h1>/,
    )
    expect(compareLayoutHtml(input, html).ok).toBe(true)
  })

  test('文字と属性は参照に書き換える', () => {
    const html = layoutToHtml({
      layout: 'content',
      slots: {
        title: md('line', '1 < 2 & 3 > 0'),
        body: [{ type: 'paragraph', content: [{ type: 'text', text: '"<script>alert(1)</script>"' }] }],
      },
    })
    expect(html).toContain('>1 &lt; 2 &amp; 3 &gt; 0</h1>')
    expect(html).toContain('<p>"&lt;script&gt;alert(1)&lt;/script&gt;"</p>')
    expect(scanSlideHtml(html).scripts).toBe(0)
    const img = layoutToHtml({
      layout: 'image_left',
      slots: { image: [{ type: 'image', attrs: { attachment: SAMPLE_IMAGE_ID, alt: 'a"b<c' } }] },
    })
    expect(img).toContain('alt="a&quot;b&lt;c"')
    expect(
      compareLayoutHtml(
        {
          layout: 'image_left',
          slots: { image: [{ type: 'image', attrs: { attachment: SAMPLE_IMAGE_ID, alt: 'a"b<c' } }] },
        },
        img,
      ).ok,
    ).toBe(true)
  })

  test('リンクは http・https・mailto だけ <a href>。ほかはリンクの見た目の文字', () => {
    expect(layoutLinkHref('https://example.com/a')).toBe('https://example.com/a')
    expect(layoutLinkHref('mailto:a@example.com')).toBe('mailto:a@example.com')
    expect(layoutLinkHref('javascript:alert(1)')).toBeNull()
    expect(layoutLinkHref('data:text/html,x')).toBeNull()
    expect(layoutLinkHref('/relative')).toBeNull()
    expect(layoutLinkHref(42)).toBeNull()
    // 今の描き方（outsideHref）と同じく、ユーザー情報のある URL・ホストの無い URL は断る。ホストは Punycode にする
    expect(layoutLinkHref('https://bank.example@evil.test/')).toBeNull()
    expect(layoutLinkHref('https://user:pw@evil.test/')).toBeNull()
    expect(layoutLinkHref('https://:pw@evil.test/')).toBeNull()
    expect(layoutLinkHref('https://evil.test/\u202Egnp.exe')).toBeNull()
    expect(layoutLinkHref('https://例え.jp/a')).toBe('https://xn--r8jz45g.jp/a')
    expect(layoutLinkHref('HTTPS://Example.COM')).toBe('https://example.com/')
    const link = (href: string) =>
      layoutToHtml({
        layout: 'content',
        slots: {
          body: [
            { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href } }] }] },
          ],
        },
      })
    expect(link('https://example.com/?a=1&b=2')).toContain('<a href="https://example.com/?a=1&amp;b=2">x</a>')
    expect(link('javascript:alert(1)')).toContain('<span class="bp-l-link">x</span>')
    expect(link('javascript:alert(1)')).not.toContain('javascript')
    expect(link('https://bank.example@evil.test/')).toContain('<span class="bp-l-link">x</span>')
    expect(link('https://bank.example@evil.test/')).not.toContain('<a ')
  })

  test('空白だけの欄は、空の欄と同じく要素を作らない', () => {
    const blank = { type: 'paragraph', content: [{ type: 'text', text: ' \u3000\t' }] }
    const br = { type: 'paragraph', content: [{ type: 'hardBreak' }] }
    const input = {
      layout: 'two_column' as const,
      slots: { title: [blank], body: [blank, br], body2: md('text', '右') },
    }
    const html = layoutToHtml(input)
    expect(html).not.toContain('bp-l-title')
    expect(html).not.toContain('bp-l-body"')
    expect(html).toContain('bp-l-body2')
    expect(compareLayoutHtml(input, html).ok).toBe(true)
    expect(layoutToHtml({ layout: 'title', slots: { title: [blank] } })).toBe('')
  })

  test('比べは、文字・グラフ・画像の違いを見つける', () => {
    const input = caseInput('content', 'chart')
    const html = layoutToHtml(input)
    expect(compareLayoutHtml(input, html.replace('月ごとの売上', '月ごとの売り上げ')).problems).toEqual(['text'])
    expect(compareLayoutHtml(input, html.replace('Jan,120', 'Jan,121')).problems).toEqual(['charts'])
    const img = caseInput('image_left', 'image')
    const ih = layoutToHtml(img)
    expect(compareLayoutHtml(img, ih.replace(/<img[^>]*>/, '')).problems).toEqual(['images'])
    expect(compareLayoutHtml(img, ih.replace('alt="新しい店の入り口"', 'alt="入り口"')).problems).toEqual(['images'])
  })

  test('比べは欄ごと。語の間の空白が消えても、文字が欄をまたいで動いても見つける。空白の数は、ならす', () => {
    const input = {
      layout: 'two_column' as const,
      slots: { title: md('line', 'Q4 review'), body: md('text', '左 の本文'), body2: md('text', '右') },
    }
    const html = layoutToHtml(input)
    const cmp = compareLayoutHtml(input, html)
    expect(cmp.ok).toBe(true)
    expect(cmp.expected).toEqual(['title\tQ4 review', 'body\t左 の本文', 'body2\t右'])
    expect(cmp.actual).toEqual(cmp.expected)
    expect(compareLayoutHtml(input, html.replace('Q4 review', 'Q4review')).problems).toEqual(['text'])
    // 「右」を左の欄へ動かす（全部つないだ文字は同じ）
    const moved = html.replace('左 の本文', '左 の本文右').replace('>右</p>', '></p>')
    expect(compareLayoutHtml(input, moved).problems).toEqual(['text'])
    expect(compareLayoutHtml(input, html.replace('Q4 review', 'Q4   review')).ok).toBe(true)
    // 箱の外の文字も見つける
    expect(compareLayoutHtml(input, `<p>おまけ</p>${html}`).problems).toEqual(['text'])
  })
})

describe('部屋の文書から（layoutSlideToHtml）', () => {
  test('見せる欄だけを読み、ノート・章には触らない', () => {
    const doc = new Y.Doc()
    const input = caseInput('content', 'hidden')
    const id = addSlide(doc, {
      layout: 'content',
      slots: input.slots,
      notes: md('notes', '発表者だけが読むメモ'),
    })
    setChapter(doc, id, '第1章')
    const before = JSON.stringify(doc.toJSON())
    const html = layoutSlideToHtml(doc, { id, layout: 'content' })
    expect(html).toBe(layoutToHtml(input))
    expect(html).not.toContain('メモ')
    expect(html).not.toContain('第1章')
    expect(html).not.toContain('隠れた欄')
    expect(JSON.stringify(doc.toJSON())).toBe(before)
  })
})
