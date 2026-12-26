// 枠へ渡す写しを、知らせの上限（SLIDE_LIMITS.htmlBytes）に収める（TG-5。TJ-3 の `<bp-chart>` を描く道の続き）。
//
// グラフを描いた SVG は、ソースの何十倍にもなる（例: 100 行・8 系列のグラフ 8 個で、54 KiB のソースが 1.4 MiB）。
// 全部描くと上限を越えるときは、前から描けるだけ描き、残りのグラフは「描けませんでした」と文で見せる。
// これで、枠が `too_large` で落ち続けることがない（ソースそのものが上限を越えるときだけ `too_large`）。
import { SLIDE_LIMITS } from '@app/content/slide/protocol'
import { type BpChartRenderWords, bpChartInk, bpChartInner, findBpCharts, MAX_BP_CHARTS, type Theme } from '@app/slides'
import { t } from '@/i18n'
import { slideHtmlForFrame } from './chart'

const bytes = (s: string) => new TextEncoder().encode(s).byteLength

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 枠へ渡す写し（`<bp-chart>` を描いたもの）。上限を越えるなら、後ろのグラフは描かずに文で見せる。 */
export function slideHtmlWithinLimit(source: string, colors: Theme['colors'], limit = SLIDE_LIMITS.htmlBytes): string {
  const all = slideHtmlForFrame(source, { colors })
  if (all === source || bytes(all) <= limit) return all
  const ink = bpChartInk(colors)
  const words = {
    typeName: (type: Parameters<NonNullable<BpChartRenderWords['typeName']>>[0]) => t(`diagram.chart.${type}`),
    noValue: t('diagram.chart.noValue'),
    cannotDraw: t('slides.chart.failed'),
  }
  const blocks = findBpCharts(source)
  // 描かない時の箱（ソースの文そのまま。大きさはソースと同じくらい）。TJ-3 の bp-chart.ts の「描けない箱」と同じ見た目。
  const plain = (body: string) =>
    // lint-tokens-ignore: 枠の中（1920×1080 の台紙）で描く箱で、アプリの文字の役割は届かない
    `<div style="padding:12px;border:2px dashed ${ink.muted};color:${ink.text};background:${ink.bg};font-size:16px">` +
    `<div style="font-weight:600;margin-bottom:8px">${esc(words.cannotDraw)}</div>` +
    // lint-tokens-ignore: 同上（枠の中の台紙）
    `<pre style="margin:0;white-space:pre-wrap;word-break:break-all;font-size:14px;color:${ink.muted}">${esc(body.trim())}</pre></div>`
  // まず全部を「描かない箱」にした大きさを見込み、前から順に、収まる限り SVG に替える。
  const inner = blocks.map((b) => plain(b.body))
  let total =
    bytes(source) + inner.reduce((n, s, i) => n + bytes(s) - bytes(blocks[i]?.body ?? ''), 0) + blocks.length * 12
  blocks.forEach((b, i) => {
    if (i >= MAX_BP_CHARTS) {
      total -= bytes(inner[i] ?? '')
      inner[i] = ''
      return
    }
    const svg = bpChartInner(b, i, ink, words)
    const grow = bytes(svg) - bytes(inner[i] ?? '')
    if (total + grow > limit) return
    total += grow
    inner[i] = svg
  })
  let out = ''
  let at = 0
  blocks.forEach((b, i) => {
    out +=
      source.slice(at, b.bodyStart) + (inner[i] ?? '') + (b.closed ? source.slice(b.bodyEnd, b.end) : '</bp-chart>')
    at = b.end
  })
  return out + source.slice(at)
}
