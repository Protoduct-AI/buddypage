// 型のスライドを HTML に移し替えた枚の、欄の中の決まり（TJ-7。SPEC_slides_ext_v03 5.5 の 3）。`deck:css` の末尾に1回だけ足す。
//
// 今の描き方（packages/web/src/slides/slides.css の `.slide-static`・`.slide-box`、Tailwind の preflight、見た目 C の色）を、
// 予約した頭 `bp-l-` のクラスに写したもの。数（段落の間 0.5em、項目の間 0.25em、字下げ 1.5em）は fit.ts と同じ。
// グラフの大きさは `<bp-chart>` の w・h に書く（to-html.ts）。箱の位置・大きさ・文字の大きさ・行の高さ・太さ・寄せは、ここではなく、要素の `style` に書く（to-html.ts）。
// 外の読み込み（`url(`・`@import`）は書かない。2 KiB まで（test/to-html.test.ts）。
//
// 色: 文字と地はテーマ（`--bp-text`・`--bp-bg`）を受け継ぐ。線・コードの地は、文字の色を薄めた色（既定のテーマで、見た目 C の
// 罫 #EBEBEB・#888888、面 #F7F7F7 とほぼ同じ）。リンクだけは、今の描き方と同じ見た目 C の青。

import { BLOCK_GAP_EM, ITEM_GAP_EM, LIST_INDENT_EM } from './fit'

/** `deck:css` に足した印（2回足さない）。 */
export const LAYOUT_CSS_MARKER = '/* bp-layout-css v1 */'

const B = '.bp-l-box'

/** 移し替えた枚の欄の決まり（印は含まない。足すのは `withLayoutCss`）。 */
export const LAYOUT_CSS = [
  `${B}{box-sizing:border-box;margin:0;container-type:size;overflow:hidden;overflow-wrap:anywhere;word-break:normal;white-space:pre-wrap;tab-size:4}`,
  `${B} *{box-sizing:border-box}`,
  `${B} p{margin:0}`,
  `${B}>*+*{margin-top:${BLOCK_GAP_EM}em}`,
  `${B} :is(ul,ol){margin:0;padding:0;padding-inline-start:${LIST_INDENT_EM}em}`,
  `${B} ul{list-style:disc}`,
  `${B} ol{list-style:decimal}`,
  `${B} :is(li+li,li>*+*,th>*+*,td>*+*){margin-top:${ITEM_GAP_EM}em}`,
  `${B} strong{font-weight:bolder}`,
  `${B} code{font-family:var(--bp-font-mono);font-size:.9em;background:color-mix(in srgb,currentColor 3.5%,transparent);border-radius:2px;padding:0 .15em}`,
  `${B} :is(a,.bp-l-link){color:#1558b0;text-decoration-line:underline;text-underline-offset:.2em}`,
  `${B} table{border-collapse:collapse;border-spacing:0;width:100%;table-layout:fixed;text-indent:0}`,
  `${B} :is(th,td){padding:0 .4em;vertical-align:top;text-align:start;border:0 solid;border-bottom:1px solid color-mix(in srgb,currentColor 9%,transparent)}`,
  `${B} th{font-weight:600;border-bottom-color:color-mix(in srgb,currentColor 50%,transparent)}`,
  `${B} bp-chart>svg{display:block}`,
  `${B} .bp-l-code{margin:0;font-family:var(--bp-font-mono);font-size:.7em;white-space:pre-wrap}`,
  `${B} .bp-l-img{display:block;max-width:100%;max-height:100%;height:auto;object-fit:contain}`,
].join('\n')

/**
 * `deck:css` の末尾に `LAYOUT_CSS` を1回だけ足した文字（印があれば、そのまま返す）。人と AI が読めて直せるように、印のコメント
 * つきで足す。土台の CSS（STARTER_CSS）は足さない（同じデッキに今ある HTML のスライドの見た目を変えないため）。
 */
export function withLayoutCss(css: string): string {
  if (css.includes(LAYOUT_CSS_MARKER)) return css
  const head = css === '' || css.endsWith('\n') ? css : `${css}\n`
  return `${head}${LAYOUT_CSS_MARKER}\n${LAYOUT_CSS}\n`
}
