// TJ-7: 移し替え（to-html.ts）の合格の線（SPEC_slides_ext_v03 5.5）の 6 型 × 8 中身。単体のテストと、e2e の絵の比べ
// （e2e/slides-to-html-real.spec.ts）が同じ表を使う。
//   - 中身は Markdown で書き、部屋と同じ読み方（`readSlotMarkdown` の `stored`）で節にする。
//   - 型に無い欄の中身（題の型のリスト・表・グラフ、画像の欄の無い型の画像）は、隠れた欄として渡す（書かれないことを確かめる）。
//   - `hidden`: 見える欄のほかに、型が見せない欄に中身がある（型を替えた後の形）。e2e は `hiddenFrom` の型で作ってから替える。
//   - `empty`: 題だけ（ほかは空）。節の型は欄が題だけなので、全部空（HTML は空の文字）。
import { LAYOUT_NAMES, type LayoutName, LAYOUTS, SLOT_KIND, type SlotName } from '../../src/layouts'
import { readSlotMarkdown } from '../../src/markdown'
import type { LayoutSlideInput } from '../../src/to-html'

export const TO_HTML_LAYOUTS: readonly LayoutName[] = LAYOUT_NAMES
export const TO_HTML_CASES = ['text', 'list', 'table', 'chart', 'image', 'overflow', 'hidden', 'empty'] as const
export type ToHtmlCase = (typeof TO_HTML_CASES)[number]

/** 単体のテストの画像の添付の ID（e2e は上げた画像の ID を渡す）。 */
export const SAMPLE_IMAGE_ID = '0123456789abcdef0123456789abcdef'

const TITLE = '四半期の振り返り'
const LONG_TITLE =
  '来期に向けた国内と海外の売上の伸びと、人手の足りない部署の採用の計画、そして新しい商品の出し方の見直し'
const LONG_PARA =
  '売上は前の期より伸びたが、人手が足りず、届けるまでの日数が延びた。お客さまの声を週ごとに読み、直す順番を決める。'

const BODY: Record<Exclude<ToHtmlCase, 'hidden' | 'empty'>, [string, string]> = {
  text: [
    'まず結論。売上は前の期より **12%** 伸びた。\n\n次の期は *海外* を広げ、[計画書](https://example.com/plan) に沿って進める。',
    '課題は人手。採用を `2名` 増やす。\\\n改行の後の行。',
  ],
  list: ['- 国内\n  - 東京\n  - 大阪\n- 海外\n  1. 台湾\n  2. 韓国', '1. 準備\n2. 実行\n   - 週ごとに見直す'],
  table: [
    '| 地域 | 売上 | 前年比 |\n| --- | --- | --- |\n| 東日本 | 120 | +8% |\n| 西日本 | 90 | -2% |',
    '表の読み方: 単位は百万円。',
  ],
  chart: ['月ごとの売上\n\n```chart\ntype: bar\nmonth,Web\nJan,120\nFeb,90\nMar,140\n```', '3月が最も高い。'],
  image: ['写真は新しい店の入り口。', '右の欄'],
  overflow: [
    Array.from({ length: 9 }, () => LONG_PARA).join('\n\n'),
    Array.from({ length: 9 }, () => LONG_PARA).join('\n\n'),
  ],
}

/** 型が見せる欄。 */
export const shownSlotsOf = (layout: LayoutName): SlotName[] => LAYOUTS[layout].slots.map((p) => p.slot)

/** hidden の中身で、型が見せない欄（e2e は `hiddenFrom` の型で書いてから、型を替える）。 */
export const HIDDEN: Record<LayoutName, { slot: SlotName; from: LayoutName }> = {
  title: { slot: 'body', from: 'content' },
  section: { slot: 'body', from: 'content' },
  content: { slot: 'body2', from: 'two_column' },
  two_column: { slot: 'image', from: 'image_left' },
  image_left: { slot: 'body2', from: 'two_column' },
  image_right: { slot: 'body2', from: 'two_column' },
}

/** 1つの組の、欄の名前 → Markdown。 */
export function caseMarkdown(
  layout: LayoutName,
  c: ToHtmlCase,
  imageId = SAMPLE_IMAGE_ID,
): Partial<Record<SlotName, string>> {
  const image = `![新しい店の入り口](attachment:${imageId})`
  if (c === 'empty')
    return layout === 'section' ? { title: '' } : { title: TITLE, subtitle: '', body: '', body2: '', image: '' }
  if (c === 'hidden') {
    const out = caseMarkdown(layout, 'text', imageId)
    for (const s of Object.keys(out) as SlotName[]) if (!shownSlotsOf(layout).includes(s)) delete out[s]
    const h = HIDDEN[layout]
    out[h.slot] = h.slot === 'image' ? image : '隠れた欄の中身。型を戻すと見える。'
    return out
  }
  const [body, body2] = BODY[c]
  const out: Partial<Record<SlotName, string>> = {
    title: c === 'overflow' ? LONG_TITLE : TITLE,
    subtitle: c === 'text' ? '2026年 第4四半期・営業部' : c === 'overflow' ? `${LONG_TITLE}。${LONG_TITLE}` : '営業部',
    body,
  }
  if (layout === 'two_column') out.body2 = body2
  if (c === 'image') out.image = image
  return out
}

/** 1つの組を、部屋と同じ読み方で節にする（決まりに合わなければ投げる）。 */
export function caseInput(layout: LayoutName, c: ToHtmlCase, imageId = SAMPLE_IMAGE_ID): LayoutSlideInput {
  const md = caseMarkdown(layout, c, imageId)
  const slots: LayoutSlideInput['slots'] = {}
  for (const [slot, text] of Object.entries(md) as [SlotName, string][]) {
    const read = readSlotMarkdown(SLOT_KIND[slot], text, 'stored')
    if (read.problems.length) throw new Error(`${layout}/${c}/${slot}: ${JSON.stringify(read.problems)}`)
    slots[slot] = read.nodes
  }
  return { layout, slots }
}
