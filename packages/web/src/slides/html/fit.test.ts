// TG-5: 描いた写しが知らせの上限を越えるときは、前から描けるだけ描き、残りは文で見せる（fit.ts）。
import { describe, expect, test } from 'bun:test'
import { slideMessage } from '@app/content/slide/protocol'
import { DEFAULT_THEME } from '@app/slides'
import { slideHtmlForFrame } from './chart'
import { slideHtmlWithinLimit } from './fit'

const bytes = (s: string) => new TextEncoder().encode(s).byteLength
const rows = Array.from(
  { length: 100 },
  (_, i) => `r${i},${Array.from({ length: 8 }, (_, j) => i + j).join(',')}`,
).join('\n')
const chart = () =>
  `<bp-chart>type: bar\nk,${Array.from({ length: 8 }, (_, j) => `s${j}`).join(',')}\n${rows}\n</bp-chart>`
const colors = DEFAULT_THEME.colors

describe('slideHtmlWithinLimit', () => {
  test('under the limit: the same as drawing all charts', () => {
    const src = `<h1>T</h1>${chart()}`
    expect(slideHtmlWithinLimit(src, colors)).toBe(slideHtmlForFrame(src, { colors }))
    expect(slideHtmlWithinLimit('<p>x</p>', colors)).toBe('<p>x</p>')
  })

  test('over the limit: the first charts are drawn, the rest show the words and their text; it fits', () => {
    const src = `<h1>T</h1>${Array.from({ length: 6 }, () => chart()).join('')}<p>end</p>`
    const all = slideHtmlForFrame(src, { colors })
    const limit = Math.floor(bytes(all) / 2)
    const out = slideHtmlWithinLimit(src, colors, limit)
    expect(bytes(out)).toBeLessThanOrEqual(limit)
    const svgs = out.match(/<svg /g)?.length ?? 0
    expect(svgs).toBeGreaterThan(0)
    expect(svgs).toBeLessThan(6)
    expect(out.match(/<bp-chart>/g)).toHaveLength(6)
    expect(out).toContain('グラフを描けませんでした。')
    expect(out).toContain('r99,')
    expect(out.startsWith('<h1>T</h1><bp-chart><svg ')).toBe(true)
    expect(out.endsWith('</bp-chart><p>end</p>')).toBe(true)
  })

  test('8 big charts (54 KiB of source) still make a message the frame accepts', () => {
    const src = Array.from({ length: 8 }, () => chart()).join('')
    const out = slideHtmlWithinLimit(src, colors)
    expect(() => slideMessage('a'.repeat(32), 1, 'edit', out, '', {}, [])).not.toThrow()
  })
})
