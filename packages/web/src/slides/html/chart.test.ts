// TJ-3: 枠へ渡す写しで `<bp-chart>` を描く（web の薄い包み）。言葉は画面の言葉、色はデッキのテーマ。
import { describe, expect, test } from 'bun:test'
import { DEFAULT_THEME } from '@app/slides'
import { slideHtmlForFrame } from './chart'

describe('slideHtmlForFrame', () => {
  test('a chart becomes an SVG in the theme colors; other text stays', () => {
    const theme = { colors: { ...DEFAULT_THEME.colors, accent: '#c2410c' } }
    const src = '<h1>T</h1><bp-chart highlight="b">k,v\na,1\nb,2\n</bp-chart>'
    const out = slideHtmlForFrame(src, theme)
    expect(out.startsWith('<h1>T</h1><bp-chart highlight="b"><svg ')).toBe(true)
    expect(out).toContain('fill="#c2410c"')
    expect(out).not.toContain('var(')
  })

  test('a dark theme uses the dark palette', () => {
    const dark = {
      colors: { bg: '#111111', text: '#f5f5f5', muted: '#a3a3a3', accent: '#60a5fa', onAccent: '#111111' },
    }
    const src = '<bp-chart>k,x,y\na,1,2\n</bp-chart>'
    const out = slideHtmlForFrame(src, dark)
    const light = slideHtmlForFrame(src, DEFAULT_THEME)
    // 系列の色（パレット）が暗い地のもの。
    const fills = (s: string) => [...s.matchAll(/stroke="(#[0-9a-f]{6})" stroke-width="1"/g)].map((m) => m[1])
    expect(fills(out)).not.toEqual(fills(light))
    expect(fills(out).length).toBeGreaterThan(0)
  })

  test('an unreadable chart shows the words and its text; no chart leaves the source as is', () => {
    const out = slideHtmlForFrame('<bp-chart>type: radar</bp-chart>', DEFAULT_THEME)
    expect(out).toContain('type: radar')
    expect(out).toContain('<pre')
    expect(slideHtmlForFrame('<p>x</p>', DEFAULT_THEME)).toBe('<p>x</p>')
  })
})
