// はみ出しの見積もりの精度を、本物のブラウザー（Playwright の Chromium）で描いた高さと比べて測る（TL-1 の報告の5章）。
// `cd packages/slides && bun run measure:browser`（結果は標準出力。`--json <道>` で全部の数を書き出す）。
//
// 描き方は fit.ts の頭の「組み方」のとおり（画面 TL-4 は、これと同じ CSS で描くこと）: 書体は画面が配る見た目 C の書体
// （packages/web/public/fonts/v1 の Inter → Noto Sans JP）、段落の間 BLOCK_GAP_EM、項目の間 ITEM_GAP_EM、字下げ
// LIST_INDENT_EM、太字 700、コードは M PLUS 1 Code、禁則は line-break: strict、長い語は折る（overflow-wrap: anywhere）。
// 開発のときだけ動かす（テストには入れない。ブラウザーと書体のファイルが要るため）。

import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { type DocNode, serializeMarkdown } from '@app/editor'
import { BLOCK_GAP_EM, estimateHeight, ITEM_GAP_EM, LIST_INDENT_EM } from '../src/fit'
import { LAYOUTS, type SlotPlace } from '../src/layouts'
import { rng } from '../test/helpers/nodes'

const FONTS = join(import.meta.dir, '..', '..', 'web', 'public', 'fonts', 'v1')

// ---- 試す中身（業務のスライドらしい文。日本語・英語・混ざり、箇条書き、太字） ----

const JA = [
  '今期の売上は前年より24%伸びた',
  '新しい導入の流れを全店に広げる',
  '解約の理由の多くは価格ではなく使い方の難しさだった',
  '次の四半期は、問い合わせの返事を半日以内にする',
  '「重要」な決めごとは、週の定例で確かめる',
  '担当：営業部（東京・大阪）',
  '在庫の数え方を、店ごとにそろえる。',
  '2026年11月27日（金）15:00〜17:30',
]
const EN = [
  'Revenue grew 24% year over year',
  'Roll out the new onboarding flow to every store',
  'Most churn came from setup friction, not price',
  'Answer support tickets within four hours',
  'Q3 OKRs: retention, activation, and expansion',
  'See https://example.com/reports/2026/q3 for details',
  'Internationalization and localization workflows',
]
const MIX = [
  'API の応答を 200 ms 以内に',
  'KPI は NPS と継続率',
  'Slack と Notion の連携を見直す',
  'v2.3 で SSO（SAML）に対応',
]

function sentence(r: () => number): string {
  const pool = r() < 0.45 ? JA : r() < 0.7 ? EN : MIX
  let s = pool[Math.floor(r() * pool.length)]!
  if (r() < 0.35) s += (pool === EN ? '. ' : '。') + pool[Math.floor(r() * pool.length)]!
  return s
}

function paragraph(r: () => number): DocNode {
  const s = sentence(r)
  if (r() < 0.25) {
    const cut = Math.floor(s.length / 3)
    return {
      type: 'paragraph',
      content: [
        { type: 'text', text: s.slice(0, cut), marks: [{ type: 'bold' }] },
        { type: 'text', text: s.slice(cut) },
      ],
    }
  }
  return { type: 'paragraph', content: [{ type: 'text', text: s }] }
}

function list(r: () => number, level: number): DocNode {
  const items: DocNode[] = []
  const n = 2 + Math.floor(r() * 4)
  for (let i = 0; i < n; i++) {
    const content: DocNode[] = [paragraph(r)]
    if (level < 2 && r() < 0.2) content.push(list(r, 2))
    items.push({ type: 'listItem', content })
  }
  return { type: r() < 0.7 ? 'bulletList' : 'orderedList', ...(r() < 0.3 ? {} : {}), content: items }
}

function body(r: () => number): DocNode[] {
  const out: DocNode[] = []
  const n = 1 + Math.floor(r() * 5)
  for (let i = 0; i < n; i++) out.push(r() < 0.5 ? list(r, 1) : paragraph(r))
  return out
}

function title(r: () => number): DocNode[] {
  let s = sentence(r)
  if (r() < 0.3) s += ` ${sentence(r)}`
  return [{ type: 'paragraph', content: [{ type: 'text', text: s }] }]
}

// ---- HTML に ----

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function html(n: DocNode): string {
  switch (n.type) {
    case 'paragraph':
      return `<p>${(n.content ?? []).map(html).join('')}</p>`
    case 'bulletList':
      return `<ul>${(n.content ?? []).map(html).join('')}</ul>`
    case 'orderedList':
      return `<ol>${(n.content ?? []).map(html).join('')}</ol>`
    case 'listItem':
      return `<li>${(n.content ?? []).map(html).join('')}</li>`
    case 'hardBreak':
      return '<br>'
    case 'text': {
      let s = esc(n.text ?? '')
      for (const m of n.marks ?? []) {
        if (m.type === 'bold') s = `<strong>${s}</strong>`
        if (m.type === 'italic') s = `<em>${s}</em>`
        if (m.type === 'code') s = `<code>${s}</code>`
      }
      return s
    }
    default:
      return ''
  }
}

const CSS = `
@import url('/fonts/fonts.css');
body { margin: 0; }
.slot { font-family: 'Inter', 'Noto Sans JP', sans-serif; font-weight: 400; line-break: strict; overflow-wrap: anywhere;
  word-break: normal; position: relative; }
.slot.bold { font-weight: 700; }
.slot p, .slot ul, .slot ol { margin: 0; }
.slot > * + * { margin-top: ${BLOCK_GAP_EM}em; }
.slot ul, .slot ol { padding-left: ${LIST_INDENT_EM}em; }
.slot li + li, .slot li > * + * { margin-top: ${ITEM_GAP_EM}em; }
.slot strong { font-weight: 700; }
.slot code { font-family: 'M PLUS 1 Code', monospace; }
`

interface Sample {
  layout: string
  slot: string
  place: SlotPlace
  nodes: DocNode[]
}

function samples(n: number): Sample[] {
  const r = rng(20261127)
  const out: Sample[] = []
  const targets: [string, SlotPlace][] = []
  for (const l of Object.values(LAYOUTS)) for (const s of l.slots) if (s.slot !== 'image') targets.push([l.name, s])
  for (let i = 0; i < n; i++) {
    const [layout, place] = targets[i % targets.length]!
    const kind = place.slot === 'body' || place.slot === 'body2' ? 'text' : 'line'
    out.push({ layout, slot: place.slot, place, nodes: kind === 'text' ? body(r) : title(r) })
  }
  return out
}

const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]!
}

async function main() {
  const N = Number(process.env.N ?? 600)
  const list = samples(N)
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.startsWith('/fonts/')) {
        return new Response(Bun.file(join(FONTS, decodeURIComponent(url.pathname.slice('/fonts/'.length)))))
      }
      const body = list
        .flatMap((s, i) =>
          s.place.fontSizes.map(
            (fs, step) =>
              `<div class="slot${s.place.bold ? ' bold' : ''}" id="s${i}_${step}" style="width:${s.place.box.w}px;font-size:${fs}px;line-height:${s.place.lineHeight};text-align:${s.place.align}">${s.nodes.map(html).join('')}</div>`,
          ),
        )
        .join('\n')
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${body}</body></html>`,
        {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        },
      )
    },
  })
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await page.goto(`http://localhost:${server.port}/`)
  await page.evaluate('document.fonts.ready')
  // unicode-range の書体は、使う字が出てから読み込まれる。読み込みの後でもう一度待つ。
  await page.waitForTimeout(500)
  await page.evaluate('document.fonts.ready')
  const loaded = (await page.evaluate(
    `[...document.fonts].filter(f => f.status === 'loaded').map(f => f.family).filter((v, i, a) => a.indexOf(v) === i)`,
  )) as string[]
  const heights = (await page.evaluate(
    `Object.fromEntries([...document.querySelectorAll('.slot')].map(e => [e.id, e.getBoundingClientRect().height]))`,
  )) as Record<string, number>
  await browser.close()
  server.stop()

  const ratios: number[] = []
  const ratiosByKind: Record<string, number[]> = { title: [], body: [] }
  let sameStep = 0
  let estSmallerFont = 0 // 見積もりのほうが小さい段を選んだ（用心しすぎ）
  let estLargerFont = 0 // 見積もりのほうが大きい段を選んだ（はみ出しを見逃す側）
  let missedOverflow = 0 // 本当は下限でもはみ出すのに、見積もりは入ると言った
  let falseOverflow = 0 // 本当は入るのに、見積もりははみ出しと言った
  let actualOverflow = 0
  const worstUnder: {
    i: number
    layout: string
    slot: string
    est: number
    actual: number
    fs: number
    markdown: string
  }[] = []
  for (let i = 0; i < list.length; i++) {
    const s = list[i]!
    const p = s.place
    let estStep = -1
    let actStep = -1
    p.fontSizes.forEach((fs, step) => {
      const est = estimateHeight(s.nodes, { width: p.box.w, fontSize: fs, lineHeight: p.lineHeight, bold: p.bold })
      const act = heights[`s${i}_${step}`]!
      ratios.push(est / act)
      ratiosByKind[s.slot === 'body' || s.slot === 'body2' ? 'body' : 'title']!.push(est / act)
      if (est < act - 0.5)
        worstUnder.push({
          i,
          layout: s.layout,
          slot: s.slot,
          est,
          actual: act,
          fs,
          markdown: serializeMarkdown(s.nodes),
        })
      if (estStep < 0 && est <= p.box.h) estStep = step
      if (actStep < 0 && act <= p.box.h) actStep = step
    })
    const last = p.fontSizes.length
    if (actStep < 0) actualOverflow++
    const e = estStep < 0 ? last : estStep
    const a = actStep < 0 ? last : actStep
    if (e === a) sameStep++
    else if (e > a) estSmallerFont++
    else estLargerFont++
    if (estStep >= 0 && actStep < 0) missedOverflow++
    if (estStep < 0 && actStep >= 0) falseOverflow++
  }
  const pct = (x: number) => `${((100 * x) / list.length).toFixed(1)}%`
  const summary = {
    samples: list.length,
    measurements: ratios.length,
    fontsLoaded: loaded,
    ratioEstOverActual: {
      min: quantile(ratios, 0),
      p5: quantile(ratios, 0.05),
      median: quantile(ratios, 0.5),
      p95: quantile(ratios, 0.95),
      max: quantile(ratios, 1),
    },
    ratioBody: {
      min: quantile(ratiosByKind.body!, 0),
      median: quantile(ratiosByKind.body!, 0.5),
      max: quantile(ratiosByKind.body!, 1),
    },
    ratioTitle: {
      min: quantile(ratiosByKind.title!, 0),
      median: quantile(ratiosByKind.title!, 0.5),
      max: quantile(ratiosByKind.title!, 1),
    },
    underEstimates: worstUnder.length,
    worstUnder: worstUnder.sort((a, b) => a.est / a.actual - b.est / b.actual).slice(0, 5),
    step: {
      same: pct(sameStep),
      estimateChoseSmallerFont: pct(estSmallerFont),
      estimateChoseLargerFont: pct(estLargerFont),
    },
    overflow: { actual: pct(actualOverflow), missed: pct(missedOverflow), falseAlarm: pct(falseOverflow) },
  }
  console.log(JSON.stringify(summary, null, 2))
  const at = process.argv.indexOf('--json')
  if (at > 0 && process.argv[at + 1])
    await Bun.write(process.argv[at + 1]!, JSON.stringify({ summary, heights }, null, 2))
}

await main()
