// TJ-3: HTML のスライドのグラフの塊 `<bp-chart>`（bp-chart.ts）。探す・読む・確かめる・写しで SVG に入れ替える。
import { describe, expect, test } from 'bun:test'
import {
  bpChartInk,
  bpChartProblems,
  countBpCharts,
  DEFAULT_THEME,
  findBpCharts,
  MAX_BP_CHARTS,
  readBpChart,
  renderBpCharts,
} from '../src'

const BODY =
  'type: bar\ntitle: 月別売上（万円）\n| 月 | 売上 |\n|---|---|\n| 10月 | 1,420 |\n| 11月 | 1,610 |\n| 12月 | 1,820 |'
const block = (attrs = '', body = BODY) => `<bp-chart${attrs}>\n${body}\n</bp-chart>`
const INK = bpChartInk(DEFAULT_THEME.colors)
const WORDS = { cannotDraw: 'グラフを描けません' }

describe('findBpCharts', () => {
  test('塊と属性と中身を読む', () => {
    const src = `<div class="slide"><h1>売上</h1>${block(' w="720" h=380 highlight="12月" values')}</div>`
    const [b, ...rest] = findBpCharts(src)
    expect(rest).toEqual([])
    expect(b?.closed).toBe(true)
    expect(b?.attrs).toEqual({ w: '720', h: '380', highlight: '12月', values: '' })
    expect(b?.body.trim()).toBe(BODY)
    expect(src.slice(b!.start, b!.end)).toBe(block(' w="720" h=380 highlight="12月" values'))
  })

  test('大文字のタグ、参照の入った属性', () => {
    const [b] = findBpCharts(`<BP-CHART Highlight="A&amp;B">k,v\nA&amp;B,1\n</Bp-Chart >`)
    expect(b?.attrs.highlight).toBe('A&B')
    const r = readBpChart(b!)
    expect(r.ok && r.highlight).toBe('A&B')
  })

  test('注釈・生の文字・svg の中は探さない', () => {
    const src = [
      `<!-- ${block()} -->`,
      `<script>var s = "${block()}"</script>`,
      `<style>/* <bp-chart> */</style>`,
      `<textarea>${block()}</textarea>`,
      `<svg><svg></svg><foreignObject>${block()}</foreignObject></svg>`,
      `<p title="<bp-chart>">x</p>`,
      block(),
    ].join('\n')
    const found = findBpCharts(src)
    expect(found.length).toBe(1)
    expect(src.slice(found[0]!.start, found[0]!.end)).toBe(block())
  })

  test('中身の `<` はグラフの文の字（閉じタグまで）', () => {
    const [b] = findBpCharts('<bp-chart>title: a <b> c\nk,v\nx,1\n</bp-chart><p>after</p>')
    expect(b?.body).toBe('title: a <b> c\nk,v\nx,1\n')
  })

  test('閉じていない塊', () => {
    const src = '<p>a</p><bp-chart>k,v\nx,1'
    const [b] = findBpCharts(src)
    expect(b?.closed).toBe(false)
    expect(b?.end).toBe(src.length)
  })
})

describe('readBpChart', () => {
  const read = (s: string) => readBpChart(findBpCharts(s)[0]!)

  test('既定の大きさと、書いた値', () => {
    const a = read(block())
    expect(a.ok && [a.w, a.h, a.highlight, a.values]).toEqual([640, 360, null, false])
    const b = read(block(' w="720" h="380px" highlight="12月" values="on"'))
    expect(b.ok && [b.w, b.h, b.highlight, b.values]).toEqual([720, 380, '12月', true])
  })

  test.each([
    [' w="79"', 'size'],
    [' w="1281"', 'size'],
    [' h="59"', 'size'],
    [' h="721"', 'size'],
    [' w="50%"', 'size'],
    [' highlight="1月"', 'highlight'],
    [' values="yes please"', 'values'],
  ])('%s は %s で描けない', (attrs, failure) => {
    const r = read(block(attrs))
    expect(r.ok ? null : r.failure).toBe(failure as never)
  })

  test('グラフの文が読めない（parseChart の理由）', () => {
    const r = read(block('', 'type: radar\nk,v\na,1'))
    expect(r.ok ? null : [r.failure, r.detail]).toEqual(['chart', 'unknown_type'])
    const e = read(block('', 'ただの文'))
    expect(e.ok).toBe(false)
  })

  test('中の注釈と参照: 注釈を除き、参照を解く', () => {
    const r = read(block('', 'title: R&amp;D <!-- note -->\nk,v\na,1'))
    expect(r.ok && r.chart.title).toBe('R&D')
  })

  test('閉じていない', () => {
    expect(read('<bp-chart>k,v\na,1')).toMatchObject({ ok: false, failure: 'unclosed' })
  })
})

describe('bpChartProblems', () => {
  test('塊が無ければ何もない', () => {
    expect(bpChartProblems('<p>x</p>')).toEqual({ count: 0, problems: [] })
  })

  test('描けない塊ごと、と数の上限', () => {
    const src = [block(), block(' w="10"'), ...Array.from({ length: MAX_BP_CHARTS - 1 }, () => block())].join('')
    const r = bpChartProblems(src)
    expect(r.count).toBe(MAX_BP_CHARTS + 1)
    expect(r.problems.map((p) => [p.index, p.failure])).toEqual([
      [1, 'size'],
      [MAX_BP_CHARTS, 'too_many'],
    ])
    expect(r.problems[0]?.raw).toBe(block(' w="10"'))
    expect(countBpCharts(src)).toBe(MAX_BP_CHARTS + 1)
  })
})

describe('renderBpCharts', () => {
  test('写しの中身を SVG と入れ替える（開きタグとほかの文字はそのまま）', () => {
    const src = `<div><bp-chart w="720" h="380" style="position:absolute;left:80px" highlight="12月" values="on">${BODY}</bp-chart><p>注</p></div>`
    const out = renderBpCharts(src, INK, WORDS)
    expect(
      out.startsWith(
        '<div><bp-chart w="720" h="380" style="position:absolute;left:80px" highlight="12月" values="on"><svg ',
      ),
    ).toBe(true)
    expect(out.endsWith('</svg></bp-chart><p>注</p></div>')).toBe(true)
    expect(out).toContain('width="720" height="380"')
    expect(out).not.toContain('| 月 |')
    expect(out).not.toContain('var(')
    expect(out).not.toMatch(/<script|on\w+=|href=|xlink/i)
  })

  test('模様の ID が塊ごとに違う', () => {
    const multi = 'k,a,b\nx,1,2\ny,3,4'
    const out = renderBpCharts(block('', multi) + block('', multi), INK, WORDS)
    expect(out).toContain('id="bpc0-p0"')
    expect(out).toContain('id="bpc1-p0"')
  })

  test('描けない塊は「描けません」と文をそのまま（逃がして）見せる', () => {
    const out = renderBpCharts(block('', 'type: radar\n<img src=x onerror=alert(1)>'), INK, WORDS)
    expect(out).toContain('グラフを描けません')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(out).not.toContain('<img')
  })

  test('閉じていない塊は閉じる。上限を越えた塊は描かない', () => {
    expect(renderBpCharts('<bp-chart>k,v\na,1', INK, WORDS).endsWith('</bp-chart>')).toBe(true)
    const many = Array.from({ length: MAX_BP_CHARTS + 1 }, () => block()).join('')
    const out = renderBpCharts(many, INK, WORDS)
    expect(out.match(/<svg /g)?.length).toBe(MAX_BP_CHARTS)
    expect(out.endsWith('<bp-chart></bp-chart>')).toBe(true)
  })

  test('塊が無ければ同じ文字', () => {
    const src = '<p>a &amp; b</p><!-- <bp-chart> -->'
    expect(renderBpCharts(src, INK, WORDS)).toBe(src)
  })
})

describe('bpChartInk', () => {
  test('明るい地・暗い地', () => {
    expect(INK.theme).toBe('light')
    expect(INK.accent).toBe(DEFAULT_THEME.colors.accent)
    const dark = bpChartInk({ bg: '#101820', text: '#FFFFFF', muted: '#9aa4ad', accent: '#ffb020' })
    expect(dark.theme).toBe('dark')
    expect(dark.text).toBe('#ffffff')
    expect(dark.grid).toMatch(/^#[0-9a-f]{6}$/)
  })

  test('形の合わない色は既定へ', () => {
    const k = bpChartInk({ bg: 'var(--x)' as string, text: 'red' })
    expect(k.bg).toBe('#ffffff')
    expect(k.text).toBe('#0d0d0d')
  })
})

describe('findBpCharts: 位置と速さ', () => {
  test('小文字にすると字の数が変わる字があっても、位置がずれない', () => {
    const src = `<p>İİİ</p><SCRIPT>İ</SCRIPT>${block()}`
    const [b] = findBpCharts(src)
    expect(src.slice(b!.start, b!.end)).toBe(block())
  })

  test('塊がたくさんでも、全体を何度も写さない（256 KiB で速く終わる）', () => {
    const one = '<bp-chart>k,v\na,1\n</bp-chart>'
    const src = one.repeat(Math.floor((256 * 1024) / one.length))
    const t = performance.now()
    expect(countBpCharts(src)).toBeGreaterThan(8000)
    expect(performance.now() - t).toBeLessThan(1000)
  })
})
