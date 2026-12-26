// HTML のスライドの土台の CSS（TJ-6。SPEC_slides_ext_v03 7.1・7.4）。`slides_create` の `starter`（既定 true）で、デッキの
// 共通の CSS（`deck:css`）の頭へ写し込む（隠れた層にしない。AI も人も読めて直せる。後で土台を変えても、古いデッキは変わらない）。
//
// 決まり:
// - 全部自前。他社の見本・配色・言い回しを写さない。見た目 C（ほぼ白と黒、大きな丸み、広い余白、癖の無いゴシック）。
// - 色・書体・余白・丸みは、全部テーマの変数（--bp-*）から。値の色は書かない（明るい・暗いのテーマのどちらでも読める）。
// - 外から読むもの（`url(`・`@import`）を書かない。動きを書かない。
// - `position: absolute` を使わない（使う時は、親に position を付ける。微調整で親を動かすと、子が跳ぶため。TJ-0・書き戻し1）。
//   `.slide` は `position: relative` で、AI が中に置く absolute の子の基準になる。
// - 文字は 18 px 以上（注は 18 px、本文 24 px 以上、題 44 px）。

/** 土台の CSS。`deck:css` の頭に写し込む。 */
export const STARTER_CSS = `/* Starter CSS. It uses the theme variables (--bp-*) only. Change or remove anything. */
.slide { position: relative; box-sizing: border-box; width: 1280px; height: 720px; overflow: hidden;
  display: flex; flex-direction: column; gap: 24px;
  padding: var(--bp-space) calc(var(--bp-space) + 16px);
  font-size: 26px; line-height: 1.5; }
.slide > * { margin: 0; }
.slide.bp-center { justify-content: center; }
.bp-kicker { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: 0.04em; color: var(--bp-muted); }
.bp-title { margin: 0; font-family: var(--bp-heading-font); font-weight: var(--bp-heading-weight);
  font-size: 44px; line-height: 1.2; letter-spacing: -0.01em; text-wrap: balance; }
.bp-title.bp-xl { font-size: 72px; line-height: 1.1; }
.bp-lead { margin: 0; font-size: 26px; color: var(--bp-muted); }
.bp-main { flex: 1; min-height: 0; }
.bp-list { margin: 0; padding-left: 1.2em; display: flex; flex-direction: column; gap: 16px; font-size: 28px; }
.bp-list li::marker { color: var(--bp-accent); }
.bp-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 48px; align-items: start; }
.bp-cols.bp-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.bp-cols.bp-split { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); align-items: center; }
.bp-cols h3 { margin: 0 0 8px; font-size: 30px; font-weight: var(--bp-heading-weight); }
.bp-cols p { margin: 0; }
.bp-cards { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 24px; }
.bp-card { box-sizing: border-box; display: flex; flex-direction: column; gap: 8px; padding: 32px;
  border-radius: var(--bp-radius); background: color-mix(in srgb, var(--bp-text) 4%, var(--bp-bg)); }
.bp-card h3 { margin: 0; font-size: 28px; font-weight: var(--bp-heading-weight); }
.bp-card p, .bp-card ul { margin: 0; }
.bp-kpi strong { display: block; font-family: var(--bp-heading-font); font-weight: var(--bp-heading-weight);
  font-size: 72px; line-height: 1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.bp-kpi span { display: block; font-size: 22px; color: var(--bp-muted); }
.bp-kpi.bp-accent { background: var(--bp-accent); color: var(--bp-on-accent); }
.bp-kpi.bp-accent span { color: var(--bp-on-accent); }
.bp-table { width: 100%; border-collapse: collapse; font-size: 24px; font-variant-numeric: tabular-nums; }
.bp-table th { padding: 12px 16px; text-align: left; font-size: 20px; font-weight: 600; color: var(--bp-muted);
  border-bottom: 2px solid var(--bp-text); }
.bp-table td { padding: 14px 16px; border-bottom: 1px solid color-mix(in srgb, var(--bp-text) 16%, var(--bp-bg)); }
.bp-table .bp-n { text-align: right; }
.bp-table tr.bp-hl td { font-weight: 700; }
.bp-quote { margin: 0; display: flex; flex-direction: column; gap: 32px; }
.bp-quote p { margin: 0; font-family: var(--bp-heading-font); font-size: 48px; line-height: 1.3; font-weight: 500;
  text-wrap: balance; }
.bp-quote cite { font-size: 24px; font-style: normal; color: var(--bp-muted); }
.bp-steps { margin: 0; padding: 0; list-style: none; display: grid; grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr); gap: 32px; }
.bp-steps li { display: flex; flex-direction: column; gap: 8px; padding-top: 24px;
  border-top: 4px solid var(--bp-accent); font-size: 24px; }
.bp-steps strong { font-size: 22px; color: var(--bp-muted); font-weight: 600; }
.bp-media { box-sizing: border-box; margin: 0; height: 520px; display: flex; align-items: center;
  justify-content: center; overflow: hidden; border-radius: var(--bp-radius);
  background: color-mix(in srgb, var(--bp-text) 6%, var(--bp-bg)); color: var(--bp-muted); font-size: 22px; }
.bp-media img { display: block; width: 100%; height: 100%; object-fit: cover; }
.bp-foot { margin: auto 0 0; font-size: 18px; color: var(--bp-muted); }
`

/** 土台の CSS で使えるクラス（手引きに並べる。順は上から）。 */
export const STARTER_CLASSES = [
  'slide',
  'bp-center',
  'bp-kicker',
  'bp-title',
  'bp-xl',
  'bp-lead',
  'bp-main',
  'bp-list',
  'bp-cols',
  'bp-3',
  'bp-split',
  'bp-cards',
  'bp-card',
  'bp-kpi',
  'bp-accent',
  'bp-table',
  'bp-n',
  'bp-hl',
  'bp-quote',
  'bp-steps',
  'bp-media',
  'bp-foot',
] as const
