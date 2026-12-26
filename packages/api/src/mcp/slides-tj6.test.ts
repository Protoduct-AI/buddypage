// TJ-6: HTML が先のスライドの道具（SPEC_slides_ext_v03 7.5・7.6、S1）。
// 本物の OAuth の層と `/mcp` の入口に、本物の部屋をつなぐ（slides-html-tools.test.ts と同じ組み立て）。
// - S1: slides_create 1回で、題・数字のカード・棒グラフ・表・年表・まとめの 8 枚。土台の CSS が頭に写り、知らせは出ない。
// - starter: false、layout を省いた add_slide、知らない引数（template）の断り。
// - layout_deprecated（型の create・add_slide・set_slot・set_layout）と、html-lint の知らせ（small_text ほか、no_notes）。
// - 門が閉じていれば（版 3。M3 の前、または戻したあと）: html だけの1枚は html_not_enabled、型の答えに layout_deprecated は付かない、手引きは型が先。
// - 説明（slidesCreateDescription）と手引き（slidesRules）の文。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { SLIDE_TEMPLATE_NAMES, STARTER_CLASSES, STARTER_CSS } from '@app/slides'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { CLOSED_TUNING, closeHtmlGate, HTML_TUNING, openHtmlGate, shutHtmlGate } from '../test/html-gate'
import { makeR2 } from '../test/harness'
import { makeMcpWorld } from '../test/mcp-kit'
import { htmlClosedTools, htmlOpenTools } from '../test/html-tools'
import { LAYOUT_DEPRECATED_LINE, slidesRules } from './tools/get-guide'
import { slidesCreateDescription } from './tools/slides-create'

const Room = await loadRoomClass(mock.module)

afterEach(closeHtmlGate)

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

// `html: false` は閉じた門と閉じた形（M3 より前の本番、前のコードへ戻した時）。`prod: true` は本番の設定そのまま（道具も門も
// 部屋も、何も替えない。M3 から開いている）。
async function setup(o: { html?: boolean; prod?: boolean } = { html: true }) {
  const w = await makeMcpWorld(
    mock.module,
    o.prod ? {} : { tools: o.html ? htmlOpenTools() : htmlClosedTools() },
  )
  const cast = await seedCast(w.db)
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  await seedShare(w.db, { artifactId: deck, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  if (o.prod) {
    // 本番の設定のまま。
  } else if (o.html) openHtmlGate()
  else shutHtmlGate()
  const rooms = makeRoomNamespace(Room, w.db, o.prod ? {} : o.html ? HTML_TUNING : CLOSED_TUNING)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({ ROOM: rooms.binding, FILES: r2, RL_WRITE: { limit: async () => ({ success: true }) } })
  const owner = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
  const read = async (id = deck) => (await w.callTool(owner, 'slides_read', { id })).data as Loose
  const edit = async (ops: Loose[], id = deck) =>
    w.callTool(owner, 'slides_edit', { id, base_version: (await read(id)).version, ops })
  const create = (args: Record<string, unknown>) => w.callTool(owner, 'slides_create', args)
  return { w, cast, deck, owner, read, edit, create }
}

/** 入力の形（zod）で断られた答え。MCP の層が isError と "Input validation error" を返す。 */
const expectShapeRefused = (r: Loose) => {
  expect(r.isError).toBe(true)
  expect(r.text).toContain('Input validation error')
}

const noticesOf = (d: Loose, notice: string) => ((d.notices ?? []) as Loose[]).filter((n) => n.notice === notice)

/** S1 の 8 枚（題・数字のカード・棒グラフ・表・年表・まとめ）。どれも土台のクラスだけで書き、ノートを付ける。 */
const S1_SLIDES = [
  {
    html: '<div class="slide bp-center"><p class="bp-kicker">Quarterly review</p><h1 class="bp-title bp-xl">Support got faster this quarter</h1><p class="bp-lead">Q3 results and next steps</p></div>',
    notes: 'Open with the one-line result.',
    chapter: 'Intro',
  },
  {
    html: '<div class="slide"><h2 class="bp-title">Replies now arrive within two hours</h2><div class="bp-cards"><div class="bp-card bp-kpi"><strong>1.8h</strong><span>First reply</span></div><div class="bp-card bp-kpi bp-accent"><strong>94%</strong><span>Solved in one day</span></div><div class="bp-card bp-kpi"><strong>4.6</strong><span>Rating</span></div></div><p class="bp-foot">Source: help desk export</p></div>',
    notes: 'Three numbers; the accent card is the headline.',
    chapter: 'Results',
  },
  {
    html: '<div class="slide"><h2 class="bp-title">September was the best month</h2><div class="bp-cols bp-split"><bp-chart w="640" h="400" highlight="Sep" values="on">type: bar\n| Month | Hours |\n|---|---|\n| Jul | 3.1 |\n| Aug | 2.4 |\n| Sep | 1.8 |</bp-chart><p class="bp-lead">The new routing rules took effect in August.</p></div></div>',
    notes: 'Point at the highlighted bar.',
    chapter: 'Results',
  },
  {
    html: '<div class="slide"><h2 class="bp-title">Every team improved</h2><table class="bp-table"><thead><tr><th>Team</th><th class="bp-n">Q2</th><th class="bp-n">Q3</th></tr></thead><tbody><tr><td>Billing</td><td class="bp-n">3.0h</td><td class="bp-n">1.9h</td></tr><tr class="bp-hl"><td>Accounts</td><td class="bp-n">2.8h</td><td class="bp-n">1.5h</td></tr><tr><td>Product</td><td class="bp-n">2.5h</td><td class="bp-n">2.0h</td></tr></tbody></table></div>',
    notes: 'Accounts moved the most.',
    chapter: 'Results',
  },
  {
    html: '<div class="slide"><h2 class="bp-title">What changed, step by step</h2><ol class="bp-steps"><li><strong>Jul</strong><span>New queues</span></li><li><strong>Aug</strong><span>Routing rules</span></li><li><strong>Sep</strong><span>Reply templates</span></li></ol></div>',
    notes: 'Walk through the three steps.',
    chapter: 'How',
  },
  {
    html: '<div class="slide"><h2 class="bp-title">Two things still slow us down</h2><ul class="bp-list"><li>Refund cases wait for finance</li><li>Night shifts have one person</li></ul></div>',
    notes: 'Be honest about the gaps.',
    chapter: 'How',
  },
  {
    html: '<div class="slide"><h2 class="bp-title">Next quarter: one hour for every reply</h2><div class="bp-cols"><div class="bp-card"><h3>Finance</h3><p>Same-day refund approval</p></div><div class="bp-card"><h3>Staffing</h3><p>Two people at night</p></div></div></div>',
    notes: 'Ask for the two decisions.',
    chapter: 'Next',
  },
  {
    html: '<div class="slide bp-center"><h2 class="bp-title bp-xl">Faster replies, two asks</h2><p class="bp-lead">Approve the refund rule and the night shift.</p></div>',
    notes: 'Close and take questions.',
    chapter: 'Next',
  },
]

describe('S1: one slides_create call makes a whole HTML deck (gate open)', () => {
  test('8 slides with notes and chapters; the CSS starts with the starter CSS; no notices', async () => {
    const s = await setup()
    const made = await s.create({
      title: 'Q3 support review',
      slides: S1_SLIDES,
      css: '.bp-title { letter-spacing: 0; }',
    })
    expect(made.error).toBeNull()
    const d = made.data as Loose
    expect(d.slides).toHaveLength(8)
    expect(d.notices).toBeUndefined()
    const back = await s.read(d.id)
    expect(back.slides).toHaveLength(8)
    for (const slide of back.slides) {
      expect(slide.layout).toBe('html')
      expect(slide.notes).toBeTruthy()
    }
    expect(back.css.startsWith(STARTER_CSS)).toBe(true)
    expect(back.css.endsWith('.bp-title { letter-spacing: 0; }')).toBe(true)
    expect(back.slides.map((x: Loose) => x.chapter).filter(Boolean)).toContain('Results')
  })

  test('starter: false writes only the given CSS', async () => {
    const s = await setup()
    const made = await s.create({ title: 'Plain', slides: [S1_SLIDES[0]], css: 'h1 { margin: 0; }', starter: false })
    expect(made.error).toBeNull()
    expect((await s.read((made.data as Loose).id)).css).toBe('h1 { margin: 0; }')
  })

  test('the starter CSS is copied even without "css"', async () => {
    const s = await setup()
    const made = await s.create({ title: 'Starter only', slides: [S1_SLIDES[0]] })
    expect(made.error).toBeNull()
    expect((await s.read((made.data as Loose).id)).css).toBe(STARTER_CSS)
  })

  test('an unknown argument ("template") is refused and no deck is made', async () => {
    const s = await setup()
    const count = () =>
      (s.w.d1.sqlite.query("SELECT count(*) AS n FROM artifacts WHERE kind = 'slides'").get() as { n: number }).n
    const before = count()
    const top = await s.create({ title: 'X', slides: [S1_SLIDES[0]], template: 'kpi' })
    expect(top.error).toMatchObject({ error: 'unknown_field' })
    const inner = await s.create({ title: 'X', slides: [{ ...S1_SLIDES[0], template: 'kpi' }] })
    expect(inner.error).toMatchObject({ error: 'unknown_field' })
    expect(count()).toBe(before)
  })

  test('add_slide with html and no layout adds an HTML slide', async () => {
    const s = await setup()
    const r = await s.edit([{ op: 'add_slide', html: '<div class="slide"><h2>Added</h2></div>', notes: 'n' }])
    expect(r.error).toBeNull()
    const back = await s.read()
    expect(back.slides.at(-1)).toMatchObject({ layout: 'html' })
    expect(noticesOf(r.data, 'layout_deprecated')).toHaveLength(0)
  })
})

describe('layout_deprecated (gate open)', () => {
  test('layout slides in slides_create, add_slide, set_slot and set_layout still work and get the notice', async () => {
    const s = await setup()
    const made = await s.create({
      title: 'Old',
      slides: [{ layout: 'title', slots: { title: 'A' } }, { layout: 'content', slots: { title: 'B' } }, S1_SLIDES[0]],
    })
    expect(made.error).toBeNull()
    expect(noticesOf(made.data, 'layout_deprecated')).toEqual([{ notice: 'layout_deprecated', count: 2 }])
    expect((made.data as Loose).notices_note).toContain('still work but will be removed')
    const id = (made.data as Loose).id as string
    const add = await s.edit([{ op: 'add_slide', layout: 'content', slots: { title: 'C' } }], id)
    expect(add.error).toBeNull()
    expect(noticesOf(add.data, 'layout_deprecated')).toHaveLength(1)
    const slide = (add.data as Loose).results[0].slide as string
    const slot = await s.edit([{ op: 'set_slot', slide, slot: 'title', markdown: 'D' }], id)
    expect(slot.error).toBeNull()
    expect(noticesOf(slot.data, 'layout_deprecated')).toHaveLength(1)
    const lay = await s.edit([{ op: 'set_layout', slide, layout: 'title' }], id)
    expect(lay.error).toBeNull()
    expect(noticesOf(lay.data, 'layout_deprecated')).toHaveLength(1)
    // ノートや章だけの直しには付かない。
    const notes = await s.edit([{ op: 'set_notes', slide, markdown: 'x' }], id)
    expect(notes.error).toBeNull()
    expect(noticesOf(notes.data, 'layout_deprecated')).toHaveLength(0)
  })
})

describe('html-lint notices (gate open)', () => {
  test('small_text, outside, too_much_text, duplicate_style, no_notes; and small_text in the shared CSS', async () => {
    const s = await setup()
    const made = await s.create({
      title: 'Lint',
      starter: false,
      css: '.tiny { font-size: 12px; }',
      slides: [
        { html: '<div class="slide"><p style="font-size:12px">Small print</p></div>', notes: 'n' },
        {
          html: '<div class="slide"><div style="position:absolute;left:1200px;width:300px">Edge</div></div>',
          notes: 'n',
        },
        { html: `<div class="slide"><p>${'word '.repeat(120)}</p></div>`, notes: 'n' },
        { html: '<div class="slide"><p style="color:red" style="font-size:30px">Two</p></div>', notes: 'n' },
        { html: '<div class="slide"><h2>No notes here</h2></div>' },
      ],
    })
    expect(made.error).toBeNull()
    const d = made.data as Loose
    const [a, b, c, e, f] = d.slides.map((x: Loose) => x.id ?? x.slide)
    const one = (notice: string, slide?: string) =>
      noticesOf(d, notice).find((n) => (slide ? n.slide === slide : n.css === true))
    expect(one('small_text', a)).toMatchObject({ count: 1 })
    expect(one('small_text')).toMatchObject({ count: 1 })
    expect(one('outside', b)).toMatchObject({ count: 1 })
    expect(one('too_much_text', c)).toMatchObject({ max: 400 })
    expect(one('duplicate_style', e)).toMatchObject({ count: 1 })
    expect(one('no_notes', f)).toBeTruthy()
    expect(noticesOf(d, 'no_notes')).toHaveLength(1)
  })
})

describe('M3: production settings open HTML slides (the tool shape and the gate switch together)', () => {
  test('the default tools have the open shape, the gate is open, and an HTML deck is made in one call', async () => {
    const s = await setup({ prod: true })
    const list = (await s.w.listTools(s.owner)).tools as Loose[]
    const create = list.find((t) => t.name === 'slides_create')
    expect(create.description).toBe(slidesCreateDescription(true))
    expect(create.inputSchema.properties.starter).toBeDefined()
    expect(create.inputSchema.properties.slides.items.required ?? []).not.toContain('layout')
    const made = await s.create({
      title: 'H',
      slides: [{ html: '<div class="slide"><h1 class="bp-title">A</h1></div>', notes: 'n' }],
    })
    expect(made.error).toBeNull()
    const id = (made.data as Loose).id as string
    const r = await s.read(id)
    expect(r.slides[0]).toMatchObject({ layout: 'html' })
    expect(r.css).toContain(STARTER_CSS.slice(0, 40))
    const added = await s.edit([{ op: 'add_slide', html: '<div class="slide"><h2>B</h2></div>', notes: 'm' }], id)
    expect(added.error).toBeNull()
  })

  test('get_guide is HTML-first with the examples; layout slides still work and get layout_deprecated', async () => {
    const s = await setup({ prod: true })
    const g = (await s.w.callTool(s.owner, 'get_guide', { kind: 'slides' })).data as Loose
    expect(g.slides).toEqual([...slidesRules(true)])
    expect(g.slide_examples.map((x: Loose) => x.name)).toEqual([...SLIDE_TEMPLATE_NAMES])
    const made = await s.create({ title: 'L', slides: [{ layout: 'title', slots: { title: 'A' } }] })
    expect(made.error).toBeNull()
    expect(JSON.stringify((made.data as Loose).notices)).toContain('layout_deprecated')
  })
})

describe('gate closed (before M3, or after rolling back to the code before M3)', () => {
  test('the tools keep the main shape: layout is required, no "starter"; layout html is html_not_enabled', async () => {
    const s = await setup({ html: false })
    // layout を省いた1枚は、main と同じく入力の形で断る（門が開くまで layout は必ず）。
    const html = await s.create({ title: 'H', slides: [{ html: '<h1>A</h1>' }] })
    expectShapeRefused(html)
    const slots = await s.create({ title: 'H', slides: [{ slots: { title: 'A' } }] })
    expectShapeRefused(slots)
    const add = await s.edit([{ op: 'add_slide', html: '<h1>A</h1>' }])
    expectShapeRefused(add)
    const starter = await s.create({ title: 'H', starter: false, slides: [{ layout: 'title', slots: { title: 'A' } }] })
    expect(starter.error).toMatchObject({ error: 'unknown_field' })
    const layoutHtml = await s.create({ title: 'H', slides: [{ layout: 'html', html: '<h1>A</h1>' }] })
    expect(layoutHtml.error).toMatchObject({ error: 'html_not_enabled' })
    const addHtml = await s.edit([{ op: 'add_slide', layout: 'html', html: '<h1>A</h1>' }])
    expect(addHtml.error).toMatchObject({ error: 'html_not_enabled' })
    const list = (await s.w.listTools(s.owner)).tools as Loose[]
    const create = list.find((t) => t.name === 'slides_create')
    expect(create.description).toBe(slidesCreateDescription(false))
    expect(create.inputSchema.properties.starter).toBeUndefined()
    expect(create.inputSchema.properties.slides.items.required).toContain('layout')
  })

  test('layout slides get no layout_deprecated', async () => {
    const s = await setup({ html: false })
    const made = await s.create({ title: 'L', slides: [{ layout: 'title', slots: { title: 'A' } }] })
    expect(made.error).toBeNull()
    expect((made.data as Loose).notices).toBeUndefined()
    expect((await s.read((made.data as Loose).id)).css).toBe('')
  })

  test('get_guide gives the layout-first rules and no examples', async () => {
    const s = await setup({ html: false })
    const g = (await s.w.callTool(s.owner, 'get_guide', { kind: 'slides' })).data as Loose
    expect(g.slides).toEqual([...slidesRules(false)])
    expect(g.slide_examples).toBeUndefined()
  })
})

describe('get_guide and the slides_create description (gate open)', () => {
  test('get_guide "slides" gives the HTML-first rules and the 11 examples', async () => {
    const s = await setup()
    const g = (await s.w.callTool(s.owner, 'get_guide', { kind: 'slides' })).data as Loose
    expect(g.slides).toEqual([...slidesRules(true)])
    expect(g.slide_examples.map((x: Loose) => x.name)).toEqual([...SLIDE_TEMPLATE_NAMES])
    const all = (await s.w.callTool(s.owner, 'get_guide', {})).data as Loose
    expect(all.slide_examples).toBeUndefined()
  })

  test('the HTML-first rules start with HTML, name every starter class and end with the layout line', () => {
    const rules = slidesRules(true)
    expect(rules[0]).toContain('HTML and CSS on a fixed 1280x720 canvas')
    expect(rules.at(-1)).toBe(LAYOUT_DEPRECATED_LINE)
    const text = rules.join('\n')
    for (const c of STARTER_CLASSES) expect(text).toContain(`.${c}`)
    for (const n of ['small_text', 'outside', 'too_much_text', 'duplicate_style', 'no_notes', 'chart_invalid'])
      expect(text).toContain(n)
    expect(slidesRules(false).join('\n')).not.toContain(LAYOUT_DEPRECATED_LINE)
  })

  test('slidesCreateDescription(true) puts HTML first; (false) keeps the layout description', () => {
    const open = slidesCreateDescription(true)
    const closed = slidesCreateDescription(false)
    expect(open.indexOf('HTML')).toBeLessThan(open.indexOf('layout'))
    expect(open).toContain('"starter"')
    expect(closed).not.toContain('"starter"')
  })
})
