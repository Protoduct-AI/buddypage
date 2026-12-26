// HTML のスライドの `<bp-chart>` を描く所（TJ-3。SPEC_slides_ext_v03 7.3・9.4）。枠へ渡すソースの写しを作る時に、本体が呼ぶ。
// 写しの `<bp-chart>` の中身を、テーマの色で描いた SVG と入れ替える（スクリプト無し。通信しない）。ソースは変えない。
// 描けない塊は、その場所に「グラフを描けませんでした」と、文をそのまま文字で見せる。
//
// 枠へ `slide` の知らせを送る所（TG-5 の `html/frame.ts`）は、`html` に `slideHtmlForFrame(source, theme)` を渡す。
import type { ChartWords } from '@app/editor'
import { bpChartInk, type BpChartRenderWords, renderBpCharts, type Theme } from '@app/slides'
import { t } from '@/i18n'

const words = (): BpChartRenderWords & ChartWords => ({
  typeName: (type) => t(`diagram.chart.${type}`),
  noValue: t('diagram.chart.noValue'),
  cannotDraw: t('slides.chart.failed'),
})

/** 枠へ渡すソース（`<bp-chart>` を描いた写し）。塊が無ければ同じ文字を返す。 */
export function slideHtmlForFrame(source: string, theme: Pick<Theme, 'colors'>): string {
  return renderBpCharts(source, bpChartInk(theme.colors), words())
}
