// T2b-12: グラフの塊（chart.ts）。表の読み方、数でないセルを飛ばす、上限、SVG に入る文字の逃がし、色だけに頼らない区別。
import { describe, expect, test } from 'bun:test'
import { CHART_LIMITS, chartAlt, chartSvg, esc, parseChart, parseNumber } from '../src/chart'
import { diagramKind } from '../src/diagram-kind'
import { parseMarkdown, serializeMarkdown } from '../src/markdown'

const ok = (src: string) => {
  const r = parseChart(src)
  if (!r.ok) throw new Error(`not ok: ${r.reason}`)
  return r.chart
}

describe('parseNumber', () => {
  test.each([
    ['120', 120],
    ['1,234', 1234],
    ['12.5', 12.5],
    ['-3', -3],
    ['−3', -3],
    ['45%', 45],
    ['¥1,200', 1200],
    ['$9.99', 9.99],
    ['１２３', 123],
    ['(5)', -5],
    ['.5', 0.5],
    [' 7 ', 7],
  ])('%s → %p', (raw, n) => expect(parseNumber(raw)).toBe(n))
  test.each(['', 'abc', '1,23', '12a', '--1', 'NaN', 'Infinity', '1e9999', '0x10', '1.2.3'])('%s は数でない', (raw) =>
    expect(parseNumber(raw)).toBeNull(),
  )
})

describe('parseChart', () => {
  test('Markdown の表。type と title。1行目は見出し、1列目は項目', () => {
    const c = ok('type: line\ntitle: 売上\n| 月 | 東京 | 大阪 |\n|---|---:|---|\n| 1月 | 120 | 80 |\n| 2月 | 130 | 90 |')
    expect(c.type).toBe('line')
    expect(c.title).toBe('売上')
    expect(c.categoryLabel).toBe('月')
    expect(c.categories).toEqual(['1月', '2月'])
    expect(c.series).toEqual([
      { name: '東京', values: [120, 130] },
      { name: '大阪', values: [80, 90] },
    ])
    expect(c.skipped).toBe(0)
  })
  test('カンマ区切り・タブ区切りも読む。種類の日本語の名前も読む。無ければ棒', () => {
    expect(ok('a,b\nx,1\ny,2').type).toBe('bar')
    expect(ok('種類: 円\na\tb\nx\t1\ny\t2').type).toBe('pie')
    expect(ok('type: 折れ線グラフ\na,b\nx,1').type).toBe('line')
  })
  test('数でないセルは飛ばして、数を数える（描けるものは描く）', () => {
    const c = ok('| 月 | A | B |\n|---|---|---|\n| 1 | 10 | なし |\n| 2 |  | 5 |\n| 3 | x | 7 |')
    expect(c.series[0]!.values).toEqual([10, null, null])
    expect(c.series[1]!.values).toEqual([null, 5, 7])
    expect(c.skipped).toBe(3)
  })
  test('円は最初の系列だけ。0 以下は飛ばす', () => {
    const c = ok('type: pie\n| k | v | w |\n|---|---|---|\n| a | 3 | 1 |\n| b | 0 | 1 |\n| c | -2 | 1 |\n| d | 5 | 1 |')
    expect(c.series).toHaveLength(1)
    expect(c.series[0]!.values).toEqual([3, null, null, 5])
    expect(c.skipped).toBe(2)
    expect(c.dropped).toBe(1)
  })
  test('描けない: 空、数が1つも無い、知らない種類、長すぎる', () => {
    expect(parseChart('')).toEqual({ ok: false, reason: 'empty' })
    expect(parseChart('title: x')).toEqual({ ok: false, reason: 'empty' })
    expect(parseChart('a,b\nx,y')).toEqual({ ok: false, reason: 'no_numbers' })
    expect(parseChart('a\nb')).toEqual({ ok: false, reason: 'no_numbers' })
    expect(parseChart('type: radar\na,b\nx,1')).toEqual({ ok: false, reason: 'unknown_type' })
    expect(parseChart('x'.repeat(CHART_LIMITS.sourceChars + 1))).toEqual({ ok: false, reason: 'too_large' })
  })
  test('上限: 100 行・8 系列を越えた分は描かず、数える', () => {
    const head = ['k', ...Array.from({ length: 10 }, (_, i) => `s${i}`)].join(',')
    const rows = Array.from({ length: 105 }, (_, i) => [`r${i}`, ...Array(10).fill('1')].join(','))
    const c = ok([head, ...rows].join('\n'))
    expect(c.categories).toHaveLength(100)
    expect(c.series).toHaveLength(8)
    expect(c.dropped).toBe(5 + 2)
  })
  test('名前は長ければ切る。見えない制御文字・向きを変える文字は落とす', () => {
    const c = ok(`k,${'長'.repeat(200)}\n‮abc\u0007,1`)
    expect(Array.from(c.series[0]!.name).length).toBe(CHART_LIMITS.labelChars)
    expect(c.categories[0]).toBe('abc')
  })
})

describe('chartSvg', () => {
  const evil = '<script>alert(1)</script>"\' onload="x" &amp; <foreignObject><iframe src=//e>'
  for (const type of ['bar', 'line', 'pie'] as const) {
    test(`${type}: 悪意の名前・題も、文字として逃がす（要素や属性にならない）`, () => {
      const c = ok(`type: ${type}\ntitle: ${evil}\n| ${evil} | ${evil} | b |\n|---|---|---|\n| ${evil} | 3 | 4 |\n| y | 5 | 6 |`)
      const { svg } = chartSvg(c, 'light')
      expect(svg).not.toContain('<script')
      expect(svg).not.toContain('<foreignObject')
      expect(svg).not.toContain('<iframe')
      expect(svg).not.toMatch(/\son[a-z]+="/)
      expect(svg).not.toContain('href')
      // 正しい XML（DOMParser が無いので、開き・閉じの数で見る）。
      const opens = (svg.match(/<(?!\/)[a-zA-Z]/g) ?? []).length
      const selfClose = (svg.match(/\/>/g) ?? []).length
      const closes = (svg.match(/<\//g) ?? []).length
      expect(opens).toBe(selfClose + closes)
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    })
  }
  test('esc: & < > " \' を逃がす', () => {
    expect(esc(`&<>"'`)).toBe('&#38;&#60;&#62;&#34;&#39;')
  })
  test('色だけに頼らない: 棒は系列ごとに模様、折れ線は線の形と点の形が違う', () => {
    const src = '| k | a | b | c |\n|---|---|---|---|\n| x | 1 | 2 | 3 |\n| y | 2 | 3 | 4 |'
    const bar = chartSvg(ok(`type: bar\n${src}`)).svg
    expect(bar).toContain('url(#p0)')
    expect(bar).toContain('url(#p1)')
    expect(bar).toContain('url(#p2)')
    const patterns = bar.match(/<pattern id="p\d+"[^>]*>.*?<\/pattern>/g) ?? []
    expect(new Set(patterns.map((p) => p.replace(/id="p\d+"/, '').replace(/#[0-9a-f]{6}/g, ''))).size).toBe(3)
    const line = chartSvg(ok(`type: line\n${src}`)).svg
    expect(line).toContain('stroke-dasharray="6 4"')
    expect(line).toContain('stroke-dasharray="2 3"')
    expect(line).toContain('<circle')
    expect(line).toContain('<rect x=')
  })
  test('円: 切れの横に、名前と割合の文字', () => {
    const { svg } = chartSvg(ok('type: pie\nk,v\nりんご,3\nみかん,1'))
    expect(svg).toContain('りんご　75%')
    expect(svg).toContain('みかん　25%')
  })
  test('代わりの文字と表', () => {
    const c = ok('type: bar\ntitle: T\n| 月 | A |\n|---|---|\n| 1 | 10 |\n| 2 | x |')
    const pic = chartSvg(c, 'dark', { typeName: () => '棒グラフ', noValue: '（値なし）' })
    expect(pic.alt).toBe('棒グラフ: T (A). 2: 1, 2')
    expect(pic.table).toEqual({ head: ['月', 'A'], rows: [['1', '10'], ['2', '（値なし）']] })
    expect(pic.svg).toContain(`<title>${esc(pic.alt)}</title>`)
    expect(chartAlt(c).startsWith('Bar chart: T')).toBe(true)
  })
  test('負の数と 0 の線、同じ値だけでも描ける', () => {
    expect(chartSvg(ok('k,v\na,-5\nb,5')).svg).toContain('<rect')
    expect(chartSvg(ok('k,v\na,3\nb,3')).height).toBeGreaterThan(0)
  })
})

describe('Markdown の囲みで書ける（文書の決まりは、ただのコードの塊）', () => {
  test('```mermaid と ```chart は、言語つきのコードの塊として往復する', () => {
    const md = '```mermaid\nflowchart LR\n  A --> B\n```\n\n```chart\ntype: pie\nk,v\na,1\n```'
    const nodes = parseMarkdown(md)
    expect(nodes.map((n) => [n.type, n.attrs?.language])).toEqual([
      ['codeBlock', 'mermaid'],
      ['codeBlock', 'chart'],
    ])
    expect(serializeMarkdown(nodes).trim()).toBe(md)
  })
  test('diagramKind', () => {
    expect(diagramKind('mermaid')).toBe('mermaid')
    expect(diagramKind('Chart')).toBe('chart')
    expect(diagramKind('js')).toBeNull()
    expect(diagramKind(null)).toBeNull()
  })
})
