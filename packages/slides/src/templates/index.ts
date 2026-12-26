// HTML のスライドの見本 11 個（TJ-6。SPEC_slides_ext_v03 7.4）。土台の CSS（`STARTER_CSS`）のクラスだけで組む。
// 手引き（get_guide の `slide_examples`）と、画面の「新しいスライド」（TJ-12）に使う。
//
// 決まり:
// - 全部自前（文・数字・並びは例として作ったもの。実在の会社・人・数字ではない）。他社の見本の絵・言い回し・配色を写さない。
// - 色・書体は、全部テーマの変数（土台の CSS 経由）。`url(`・`@import`・スクリプト・外の絵を使わない。
// - `position: absolute` を使わない（微調整で親を動かした時に子が跳ばない。TJ-0 の `anch` が 0）。
// - 文字は 18 px 以上。1枚の文字は少なく（html-lint の too_much_text の下）。
// - 最初の6つは、今の型（title・section・bullets・two_column・image_text・big_number）に当たる。

/** 見本の名前（並びは手引き・画面に出す順）。 */
export const SLIDE_TEMPLATE_NAMES = [
  'title',
  'section',
  'bullets',
  'two_column',
  'image_text',
  'kpi',
  'chart',
  'table',
  'quote',
  'timeline',
  'blank',
] as const

export type SlideTemplateName = (typeof SLIDE_TEMPLATE_NAMES)[number]

export interface SlideTemplate {
  name: SlideTemplateName
  /** 何に使うか（英語。手引きに出す）。 */
  use: string
  /** スライドの HTML（土台の CSS を前提にする）。 */
  html: string
  /** 話す中身の例（英語）。 */
  notes: string
}

const T = (name: SlideTemplateName, use: string, notes: string, lines: readonly string[]): SlideTemplate => ({
  name,
  use,
  notes,
  html: `${lines.join('\n')}\n`,
})

/** 見本 11 個（`SLIDE_TEMPLATE_NAMES` の順）。 */
export const SLIDE_TEMPLATES: readonly SlideTemplate[] = [
  T('title', 'Opening slide: deck title, one line of context, presenter and date.', 'Welcome. Say what the audience will be able to decide after this talk.', [
    '<div class="slide bp-center">',
    '  <p class="bp-kicker">Quarterly review</p>',
    '  <h1 class="bp-title bp-xl">Support costs fell while answers got faster</h1>',
    '  <p class="bp-lead">What changed in Q3 and what we propose for Q4</p>',
    '  <p class="bp-foot">Operations team · October</p>',
    '</div>',
  ]),
  T('section', 'Chapter divider: number and name of the next part.', 'Bridge from the last part. Say in one sentence what this part answers.', [
    '<div class="slide bp-center">',
    '  <p class="bp-kicker">Part 2</p>',
    '  <h2 class="bp-title bp-xl">Where the time went</h2>',
    '</div>',
  ]),
  T('bullets', 'A conclusion and three to five short supporting points.', 'Read the title, then give one example for each point.', [
    '<div class="slide">',
    '  <p class="bp-kicker">Findings</p>',
    '  <h2 class="bp-title">Three changes did most of the work</h2>',
    '  <ul class="bp-list bp-main">',
    '    <li>Common questions now get a written answer within an hour</li>',
    '    <li>One shared queue replaced four team inboxes</li>',
    '    <li>Weekly review of the ten slowest requests</li>',
    '  </ul>',
    '  <p class="bp-foot">Source: internal request log, July to September</p>',
    '</div>',
  ]),
  T('two_column', 'Compare two options or show before and after.', 'Walk left to right. End on the option you recommend.', [
    '<div class="slide">',
    '  <p class="bp-kicker">Options</p>',
    '  <h2 class="bp-title">Option B is cheaper to run after six months</h2>',
    '  <div class="bp-cols bp-main">',
    '    <div class="bp-card">',
    '      <h3>A. Keep the current tool</h3>',
    '      <p>No migration work. Licence cost rises 20% next year.</p>',
    '    </div>',
    '    <div class="bp-card">',
    '      <h3>B. Move to the shared queue</h3>',
    '      <p>Two weeks of migration. Lower cost from month seven.</p>',
    '    </div>',
    '  </div>',
    '  <p class="bp-foot">Costs are estimates for planning only</p>',
    '</div>',
  ]),
  T('image_text', 'One picture with a short explanation. Replace the placeholder with <img src="attachment:<id>" alt="...">.', 'Describe what the picture shows before you explain why it matters.', [
    '<div class="slide">',
    '  <div class="bp-cols bp-split bp-main">',
    '    <figure class="bp-media">Image placeholder</figure>',
    '    <div>',
    '      <p class="bp-kicker">Field visit</p>',
    '      <h2 class="bp-title">The new layout cut walking time in half</h2>',
    '      <p class="bp-lead">Packing tables now sit next to the shelves they use most.</p>',
    '    </div>',
    '  </div>',
    '</div>',
  ]),
  T('kpi', 'Two to four key numbers, each with a label. Highlight the one that matters most.', 'Start with the highlighted number. Give the comparison period for each.', [
    '<div class="slide">',
    '  <p class="bp-kicker">Results</p>',
    '  <h2 class="bp-title">Answers arrive three times faster</h2>',
    '  <div class="bp-cards bp-main">',
    '    <div class="bp-card bp-kpi bp-accent"><strong>2.1 h</strong><span>Median first answer, down from 6.4 h</span></div>',
    '    <div class="bp-card bp-kpi"><strong>−18%</strong><span>Cost per request</span></div>',
    '    <div class="bp-card bp-kpi"><strong>94%</strong><span>Requests closed within a week</span></div>',
    '  </div>',
    '  <p class="bp-foot">Q3 compared with Q2</p>',
    '</div>',
  ]),
  T('chart', 'A chart with two or three takeaways. Numbers go in <bp-chart>.', 'Point at the highlighted bar first, then read the takeaways.', [
    '<div class="slide">',
    '  <p class="bp-kicker">Trend</p>',
    '  <h2 class="bp-title">Requests grew, cost did not</h2>',
    '  <div class="bp-cols bp-split bp-main">',
    '    <bp-chart w="640" h="400" highlight="Sep" values="on">',
    'type: bar',
    'title: Requests per month',
    '| Month | Requests |',
    '|---|---|',
    '| Jul | 1,240 |',
    '| Aug | 1,380 |',
    '| Sep | 1,610 |',
    '    </bp-chart>',
    '    <div class="bp-card">',
    '      <h3>Takeaways</h3>',
    '      <p>Volume up 30% in a quarter.</p>',
    '      <p>Same team size, no overtime.</p>',
    '    </div>',
    '  </div>',
    '  <p class="bp-foot">Source: request log. Counts per calendar month</p>',
    '</div>',
  ]),
  T('table', 'A small table (up to about 6 rows). Right-align numbers with bp-n and mark one row with bp-hl.', 'Say which row to look at and why.', [
    '<div class="slide">',
    '  <p class="bp-kicker">By channel</p>',
    '  <h2 class="bp-title">Chat is now the fastest channel</h2>',
    '  <table class="bp-table">',
    '    <thead><tr><th>Channel</th><th class="bp-n">Requests</th><th class="bp-n">Median answer</th></tr></thead>',
    '    <tbody>',
    '      <tr class="bp-hl"><td>Chat</td><td class="bp-n">2,310</td><td class="bp-n">0.8 h</td></tr>',
    '      <tr><td>Email</td><td class="bp-n">1,450</td><td class="bp-n">3.9 h</td></tr>',
    '      <tr><td>Phone</td><td class="bp-n">470</td><td class="bp-n">1.2 h</td></tr>',
    '    </tbody>',
    '  </table>',
    '  <p class="bp-foot">Q3. Hours are working hours</p>',
    '</div>',
  ]),
  T('quote', 'One short quote with its source.', 'Pause after the quote. Say why this voice matters.', [
    '<div class="slide bp-center">',
    '  <blockquote class="bp-quote">',
    '    <p>“I asked at nine and had the answer before my coffee got cold.”</p>',
    '    <cite>Customer survey, September</cite>',
    '  </blockquote>',
    '</div>',
  ]),
  T('timeline', 'Three to five steps or dates in order.', 'Go left to right. Say which step is next and who owns it.', [
    '<div class="slide">',
    '  <p class="bp-kicker">Plan</p>',
    '  <h2 class="bp-title">The shared queue is live for everyone by December</h2>',
    '  <ol class="bp-steps bp-main">',
    '    <li><strong>October</strong>Move two pilot teams</li>',
    '    <li><strong>November</strong>Train all leads</li>',
    '    <li><strong>December</strong>Switch off old inboxes</li>',
    '    <li><strong>January</strong>Review the first month</li>',
    '  </ol>',
    '  <p class="bp-foot">Dates are targets, reviewed monthly</p>',
    '</div>',
  ]),
  T('blank', 'An empty slide with only the padded canvas. Build your own layout inside.', 'Add the speaker notes for this slide.', [
    '<div class="slide">',
    '  <h2 class="bp-title">Title as a full sentence</h2>',
    '</div>',
  ]),
]

/** 名前で見本を引く。 */
export function slideTemplate(name: SlideTemplateName): SlideTemplate {
  const found = SLIDE_TEMPLATES.find((t) => t.name === name)
  if (!found) throw new Error(`unknown slide template: ${name}`)
  return found
}
