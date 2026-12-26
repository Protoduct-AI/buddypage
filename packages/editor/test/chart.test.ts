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
    const c = ok(
      'type: line\ntitle: 売上\n| 月 | 東京 | 大阪 |\n|---|---:|---|\n| 1月 | 120 | 80 |\n| 2月 | 130 | 90 |',
    )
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
      const c = ok(
        `type: ${type}\ntitle: ${evil}\n| ${evil} | ${evil} | b |\n|---|---|---|\n| ${evil} | 3 | 4 |\n| y | 5 | 6 |`,
      )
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
    expect(pic.table).toEqual({
      head: ['月', 'A'],
      rows: [
        ['1', '10'],
        ['2', '（値なし）'],
      ],
    })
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

// TJ-3: 描き方の指定（第4引数）を足した。書かない時は、足す前と1字も変わらない（文書・型のスライドのグラフの絵）。
describe('chartSvg: 第4引数を書かない時の絵は変わらない（TJ-3）', () => {
  // 足す前（main 12e5a53a）の chartSvg の出力（JSON）の sha256 の頭 32 字。
  const BEFORE: [string, 'light' | 'dark', string][] = [
    [
      'type: bar\ntitle: 月別売上（万円）\n| 月 | 売上 |\n|---|---|\n| 10月 | 1,420 |\n| 11月 | 1,610 |\n| 12月 | 1,820 |',
      'light',
      '98ebc7be3469ee1b7df7a43a592662a9',
    ],
    [
      'type: bar\n| 月 | 東京 | 大阪 | 名古屋 |\n|---|---|---|---|\n| 1月 | 120 | 80 | 40 |\n| 2月 | -30 | 95 | 60 |',
      'dark',
      '23fec76d8de7150c6edf58082a09b0d0',
    ],
    ['type: line\ntitle: Trend\nk,a,b\nQ1,1,2\nQ2,,3\nQ3,4,1\nQ4,2.5,0.3', 'light', 'a96cc430054833621d4b3ed259cc5e4a'],
    [
      'type: pie\ntitle: シェア\nk,v\nりんご,3\nみかん,1\nぶどう,0.2\nなし,-1',
      'light',
      'd5d85c48c8d141a53a5519a950b5aaf7',
    ],
    ['type: pie\nk,v\nonly,5', 'dark', '96bab00e4e1992b19b87a42c107cf3f2'],
    [
      'k,v\nとても長い項目の名前ですね本当に,10\nもう一つの長い長い項目の名前,20\nc,30\nd,40\ne,50\nf,60',
      'light',
      '18cd9c2c7b46ee89e8e08aff91247634',
    ],
    ['k,v\na,3\nb,3', 'light', 'b520533320b4b22493145fe29c90a4a9'],
    [
      'type: line\nk,s1,s2,s3,s4,s5,s6,s7,s8,s9\na,1,2,3,4,5,6,7,8,9\nb,9,8,7,6,5,4,3,2,1',
      'dark',
      'c3a152b0fc47f592468c2c17b86e4f26',
    ],
    ['title: <script>&"\'\nk,v\n<b>x</b>,0.004\ny,0.5', 'light', '0330e0164bf5f453bd18e8ddbf7f1ea0'],
  ]
  test.each(BEFORE)('%#', (src, theme, hash) => {
    const out = JSON.stringify(chartSvg(ok(src), theme))
    const h = new Bun.CryptoHasher('sha256').update(out).digest('hex').slice(0, 32)
    expect(h).toBe(hash)
    // 空の指定も同じ。
    expect(JSON.stringify(chartSvg(ok(src), theme, undefined, {}))).toBe(out)
  })
})

describe('chartSvg: 描き方の指定（TJ-3）', () => {
  const bar = ok('k,v\nA,10\nB,20\nC,-5')
  const multi = ok('k,x,y\nA,1,2\nB,3,4')
  const line = ok('type: line\nk,v\nA,1\nB,3')
  const pie = ok('type: pie\nk,v\nA,1\nB,3\nC,2')

  test('大きさ: 外の大きさは指定どおり、中は仮の大きさで描く', () => {
    const p = chartSvg(bar, 'light', undefined, { size: { width: 960, height: 540 } })
    expect(p.width).toBe(960)
    expect(p.height).toBe(540)
    expect(p.svg).toContain('width="960" height="540" viewBox="0 0 480 270"')
    expect(p.svg).toContain('style="display:block"')
    for (const c of [pie, line, multi]) {
      const q = chartSvg(c, 'light', undefined, { size: { width: 400, height: 200 } })
      expect(q.svg).toMatch(/^<svg [^>]*width="400" height="200"/)
    }
  })

  test('大きさ: 範囲の外は範囲に寄せる', () => {
    const p = chartSvg(bar, 'light', undefined, { size: { width: 5, height: 99999 } })
    expect([p.width, p.height]).toEqual([80, 720])
    const q = chartSvg(bar, 'light', undefined, { size: { width: Number.NaN, height: 300 } })
    expect(q.width).toBe(80)
  })

  test('色: 形の合う色だけを使う（var() や url() は使わない）', () => {
    const p = chartSvg(bar, 'light', undefined, { ink: { muted: '#112233', text: 'var(--x)', bg: 'url(x)' } })
    expect(p.svg).toContain('#112233')
    expect(p.svg).not.toContain('var(')
    expect(p.svg).not.toContain('url(x)')
  })

  test('強調: 1系列の棒は強調の色、ほかは薄い色。名前は太字', () => {
    const p = chartSvg(bar, 'light', undefined, { highlight: 'B', ink: { accent: '#ff0000', muted: '#999999' } })
    expect(p.svg).toContain('fill="#ff0000" stroke="#ff0000"')
    expect(p.svg).toContain('fill="#999999" stroke="#999999"')
    expect(p.svg).toMatch(/font-weight="700">B</)
  })

  test('強調: 複数系列・線は帯、円は切れを外へ', () => {
    expect(chartSvg(multi, 'light', undefined, { highlight: 'A' }).svg).toContain('fill-opacity="0.5"')
    expect(chartSvg(line, 'light', undefined, { highlight: 'B' }).svg).toContain('fill-opacity="0.5"')
    const pp = chartSvg(pie, 'light', undefined, { highlight: 'B' }).svg
    expect(pp).not.toBe(chartSvg(pie).svg)
    expect(pp).toMatch(/font-weight="700">B/)
  })

  test('強調: 合う項目が無ければ何もしない', () => {
    expect(chartSvg(bar, 'light', undefined, { highlight: 'Z' }).svg).toBe(chartSvg(bar).svg)
  })

  test('値のラベル: 棒・点の上（負は下）に出す', () => {
    const p = chartSvg(bar, 'light', undefined, { values: true }).svg
    for (const v of ['10', '20', '-5']) expect(p).toContain(`font-size="11">${v}</text>`)
    expect(chartSvg(line, 'light', undefined, { values: true }).svg).toContain('font-size="11">3</text>')
  })

  test('模様の ID の頭: 埋め込んでも ID がぶつからない。形の合わない頭は使わない', () => {
    const p = chartSvg(multi, 'light', undefined, { idPrefix: 'c1-' }).svg
    expect(p).toContain('id="c1-p0"')
    expect(p).toContain('url(#c1-p1)')
    expect(p).not.toContain('url(#p0)')
    expect(chartSvg(multi, 'light', undefined, { idPrefix: '"><x' }).svg).toBe(chartSvg(multi).svg)
  })
})
