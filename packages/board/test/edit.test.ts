// できたボードへの追加と直し（board_edit の元の計算）。人が置いた・動かした要素の扱い、照らす要素の一覧、上限。
// 試作C の test/edit.test.ts のうち、配置にあたるもの（追加、人の要素、直す・動かす・消す・見た目）を移した。
// 版の照合そのもの（状態ベクトル）は、部屋の改訂番号に替わるので T3a-3 に移す。ここでは、照らす要素の一覧（touched）が、
// 試作の照合と同じ組を返すことを確かめる。
import { describe, expect, test } from 'bun:test'
import { BOARD_FONT_FAMILIES, bbox, isUntouched, seededRng } from '../src/elements'
import { planEdit, type EditOp } from '../src/edit'
import { layoutBoard } from '../src/layout'
import { readBoard } from '../src/read'
import { BoardRequestError } from '../src/request'
import { BOARD_LIMITS, checkElement, semOf } from '../src/rules'
import { SAMPLES } from '../src/samples'
import type { BoardElement, BoardRequest } from '../src/types'
import { allProblems, humanRect, overlaps } from './helpers/problems'

let seed = 100
const opts = () => ({ rng: seededRng(++seed), now: 2 })

function build(req: BoardRequest): BoardElement[] {
  return layoutBoard(req, { rng: seededRng(1), now: 1 }).elements
}

/** 操作を当てた後の要素（消した印は除く）。書く要素は、全部が部屋の決まりに合う。 */
function apply(els: BoardElement[], ops: EditOp[]) {
  const before = JSON.stringify(els)
  const plan = planEdit(els, ops, opts())
  // 計算は、渡した要素を書き換えない
  expect(JSON.stringify(els)).toBe(before)
  for (const p of plan.puts) {
    expect(checkElement(p, p.id)).toEqual([])
    // サーバーが作る・直す文字は、決めた書体の番号だけ（R8）
    if (p.type === 'text' && semOf(p) !== null) expect(BOARD_FONT_FAMILIES).toContain(p.fontFamily!)
  }
  const map = new Map(els.map((e) => [e.id, e]))
  for (const p of plan.puts) map.set(p.id, p)
  const all = [...map.values()]
  return { plan, all, live: all.filter((e) => !e.isDeleted) }
}

function refused(fn: () => unknown): BoardRequestError {
  try {
    fn()
  } catch (e) {
    if (e instanceof BoardRequestError) return e
    throw e
  }
  throw new Error('断られなかった')
}

const stacked: BoardRequest = {
  title: '上下に並んだボード',
  layout: { type: 'column' },
  units: [
    {
      type: 'section',
      id: 'top',
      title: '上のセクション',
      color: 'pink',
      layout: { type: 'grid', columns: 2 },
      notes: ['一', '二', '三', '四'],
    },
    { type: 'section', id: 'mid', title: 'まん中のセクション', color: 'green', notes: ['あ', 'い', 'う'] },
    { type: 'flow', id: 'bottom', steps: ['はじめ', 'つぎ', 'おわり'] },
  ],
}

describe('できたボードへの追加', () => {
  test('セクションに付箋を足すと、枠が下に広がり、下のものが同じだけ下へずれる', () => {
    const els = build(stacked)
    const frame0 = els.find((e) => e.id === 'top')!
    const mid0 = els.find((e) => e.id === 'mid')!
    const flowStep0 = els.find((e) => semOf(e)?.kind === 'flow-step')!
    const { plan, live } = apply(els, [{ op: 'add_note', section: 'top', text: '五つ目の付箋' }])
    expect(plan.report[0]!.placed).toBe('section-grown-down')
    expect(plan.report[0]!.moved).toBeGreaterThan(0)
    const frame1 = live.find((e) => e.id === 'top')!
    const grown = frame1.height - frame0.height
    expect(grown).toBeGreaterThan(90)
    expect(frame1.y).toBe(frame0.y)
    expect(live.find((e) => e.id === 'mid')!.y).toBe(mid0.y + grown)
    expect(live.find((e) => e.id === flowStep0.id)!.y).toBe(flowStep0.y + grown)
    expect(allProblems(live)).toEqual([])
    expect(
      readBoard(live)
        .sections.find((s) => s.id === 'top')!
        .notes.map((n) => n.text),
    ).toEqual(['一', '二', '三', '四', '五つ目の付箋'])
    // サーバーがずらした要素は、「サーバーが置いたまま」として扱い続ける
    expect(isUntouched(live.find((e) => e.id === 'mid')!)).toBe(true)
    expect(isUntouched(frame1)).toBe(true)
  })

  test('枠の中に空きがあれば、枠を広げずに、空きに置く', () => {
    const els = build({
      units: [
        {
          type: 'section',
          id: 's',
          title: '空きあり',
          layout: { type: 'grid', columns: 3 },
          notes: ['1', '2', '3', '4'],
        },
      ],
    })
    const frame0 = els.find((e) => e.id === 's')!
    const { plan, live } = apply(els, [{ op: 'add_note', section: 's', text: '5' }])
    expect(plan.report[0]!.placed).toBe('in-section')
    expect(live.find((e) => e.id === 's')!.height).toBe(frame0.height)
    expect(plan.puts.length).toBe(2) // 付箋と中の文字だけ
    expect(allProblems(live)).toEqual([])
  })

  test('付箋を20枚つづけて足しても、重ならず、はみ出さない（長い文と絵文字も混ぜる）', () => {
    let els = build(SAMPLES.sections!)
    const sections = ['komatta', 'umaku', 'kikitai']
    for (let i = 0; i < 20; i++) {
      const text =
        i % 5 === 4
          ? `長い付箋。${'棚の番号を本部の決まりにそろえて、古いシールをはがす。'.repeat(2)}`
          : i % 5 === 2
            ? `絵文字 👍🏽1️⃣🇯🇵 ${i + 1} ✅✅✅✅✅✅`
            : `足した付箋 ${i + 1}`
      const r = apply(els, [{ op: 'add_note', section: sections[i % 3], text }])
      expect(allProblems(r.live)).toEqual([])
      els = r.all
    }
    expect(readBoard(els).sections.reduce((n, s) => n + s.notes.length, 0)).toBe(11 + 20)
  })

  test('新しい単位（セクション・流れ・年表・文字・付箋）は、今ある要素と重ならない空きに置く。もとの要素は変わらない', () => {
    let els = build(SAMPLES.sections!)
    const before = new Map(els.map((e) => [e.id, JSON.stringify(e)]))
    const units: EditOp[] = [
      {
        op: 'add_unit',
        unit: {
          type: 'section',
          title: '次に試すこと',
          color: 'blue',
          notes: ['棚の番号をそろえる', '入れた人の名前を残す', '売れ筋30品を月1回数える'],
        },
      },
      { op: 'add_unit', unit: SAMPLES.timeline!.units[0]! },
      { op: 'add_unit', unit: SAMPLES.flow!.units[0]! },
      { op: 'add_unit', unit: { type: 'text', text: 'メモ: 12月の会で決める' } },
      { op: 'add_note', text: 'セクションに入れない付箋', color: 'purple' },
    ]
    for (const op of units) {
      const r = apply(els, [op])
      expect(allProblems(r.live)).toEqual([])
      els = r.all
    }
    for (const e of els) if (before.has(e.id)) expect(JSON.stringify(e)).toBe(before.get(e.id)!)
    const out = readBoard(els)
    expect(out.sections.map((s) => s.title)).toContain('次に試すこと')
    expect(out.timelines.length).toBe(1)
    expect(out.flows.length).toBe(1)
  })

  test('足した要素の重なりの順: セクションの中の付箋はフレームより後ろ、新しい単位はいちばん前', () => {
    const els = build(stacked)
    const { plan } = apply(els, [
      { op: 'add_note', section: 'mid', text: '中へ' },
      { op: 'add_unit', unit: { type: 'note', text: '外へ' } },
    ])
    const frame = els.find((e) => e.id === 'mid')!
    const inSection = plan.puts.filter((p) => p.frameId === 'mid')
    expect(inSection.length).toBe(2)
    for (const p of inSection) expect(p.index! < frame.index!).toBe(true)
    const top = els
      .map((e) => e.index!)
      .sort()
      .at(-1)!
    const added = plan.puts.find((p) => semOf(p)?.kind === 'note' && !p.frameId)!
    expect(added.index! > top).toBe(true)
  })
})

describe('人が置いた・動かした要素があるボードへの追加', () => {
  test('枠のすぐ下に人が描いた要素があるときは、それを動かさず、枠を右に広げる', () => {
    const els = build(stacked).filter(
      (e) => semOf(e)?.unit !== 'mid' && semOf(e)?.unit !== 'bottom' && e.frameId !== 'mid',
    )
    const frame0 = els.find((e) => e.id === 'top')!
    const h = humanRect('h1', frame0.x + 20, frame0.y + frame0.height + 20)
    const { plan, live } = apply([...els, h], [{ op: 'add_note', section: 'top', text: '五つ目' }])
    expect(plan.report[0]!.placed).toBe('section-grown-right')
    expect(plan.puts.some((p) => p.id === 'h1')).toBe(false)
    const frame1 = live.find((e) => e.id === 'top')!
    expect(frame1.width).toBeGreaterThan(frame0.width)
    expect(frame1.height).toBe(frame0.height)
    expect(allProblems(live.filter((e) => e.id !== 'h1'))).toEqual([])
    expect(bbox(live.find((e) => e.id === 'h1')!).y).toBeGreaterThanOrEqual(frame1.y + frame1.height)
  })

  test('下にも右にも人が置いた要素があるときは、付箋を枠の外の空きに置いて、知らせる', () => {
    const els = build(stacked).filter((e) => semOf(e)?.unit === 'top' || e.frameId === 'top' || e.id === 'top')
    const f = els.find((e) => e.id === 'top')!
    const humans = [humanRect('below', f.x + 20, f.y + f.height + 20), humanRect('right', f.x + f.width + 20, f.y + 20)]
    const { plan, live } = apply([...els, ...humans], [{ op: 'add_note', section: 'top', text: '置き場が無い付箋' }])
    expect(plan.report[0]!.placed).toBe('outside-section')
    expect(plan.report[0]!.warnings![0]).toContain('outside the section')
    expect(plan.puts.every((p) => p.id !== 'below' && p.id !== 'right' && p.id !== 'top')).toBe(true)
    const added = live.find((e) => e.id === plan.report[0]!.ids[0])!
    expect(added.frameId).toBe(null)
    // 色はセクションの色を引き継ぐ
    expect(semOf(added)!.color).toBe('pink')
    for (const e of live) {
      if (e.id === added.id || e.containerId === added.id) continue
      expect(overlaps(bbox(added), bbox(e))).toBe(false)
    }
  })

  test('人が動かしたセクションは、ほかの追加のために動かされない。押されたものは、その向こうへ送る', () => {
    const els = build(stacked)
    // 人が「まん中のセクション」を、少し右下へ動かした（中身もいっしょに動く。置いた位置の記録は古いまま）
    const moved = els.map((e) =>
      e.id === 'mid' || e.frameId === 'mid' ? { ...e, x: e.x + 30, y: e.y + 10, version: e.version + 1 } : e,
    )
    const mid0 = moved.find((e) => e.id === 'mid')!
    const { plan, live } = apply(moved, [
      { op: 'add_note', section: 'top', text: '五' },
      { op: 'add_note', section: 'top', text: '六' },
      { op: 'add_note', section: 'top', text: '七' },
    ])
    const mid1 = live.find((e) => e.id === 'mid')!
    expect([mid1.x, mid1.y]).toEqual([mid0.x, mid0.y])
    expect(plan.puts.some((p) => p.id === 'mid' || p.frameId === 'mid')).toBe(false)
    expect(allProblems(live)).toEqual([])
  })

  test('人が中の付箋を消したセクションに足すと、今ある付箋を動かさず、空いた所に置く', () => {
    const els = build({
      units: [
        {
          type: 'section',
          id: 's',
          title: '並べ替え済み',
          layout: { type: 'grid', columns: 2 },
          notes: ['1', '2', '3', '4'],
        },
      ],
    })
    const second = els.filter((e) => semOf(e)?.kind === 'note')[1]!
    const edited = els.map((e) => (e.id === second.id || e.containerId === second.id ? { ...e, isDeleted: true } : e))
    const { plan, live } = apply(edited, [{ op: 'add_note', section: 's', text: '空いた所へ' }])
    expect(plan.report[0]!.placed).toBe('in-section')
    const added = live.find((e) => e.id === plan.report[0]!.ids[0])!
    expect([added.x, added.y]).toEqual([second.x, second.y])
    expect(allProblems(live)).toEqual([])
  })

  test('人が描いた要素が散らばったボードに、単位を10個足しても、人の要素は動かず、足したものどうしも重ならない', () => {
    let els: BoardElement[] = [
      ...build(SAMPLES.sections!),
      humanRect('h1', 300, 600),
      humanRect('h2', 900, 520, 300, 200),
      humanRect('h3', -200, 100, 150, 300),
    ]
    // 人の要素は ID で名指しする（サーバーが振る ID も h で始まりうる）
    const HUMANS = new Set(['h1', 'h2', 'h3'])
    const human0 = JSON.stringify(els.filter((e) => HUMANS.has(e.id)))
    const addedIds = new Set<string>()
    for (let i = 0; i < 10; i++) {
      const op: EditOp =
        i % 2 === 0
          ? { op: 'add_unit', unit: { type: 'section', title: `足したセクション ${i}`, notes: ['a', 'b', 'c'] } }
          : { op: 'add_note', text: `ばらの付箋 ${i}` }
      const r = apply(els, [op])
      for (const p of r.plan.puts) addedIds.add(p.id)
      els = r.all
      expect(allProblems(els.filter((e) => !HUMANS.has(e.id)))).toEqual([])
      for (const h of els.filter((e) => HUMANS.has(e.id)))
        for (const e of els.filter((x) => addedIds.has(x.id))) expect(overlaps(bbox(h), bbox(e))).toBe(false)
    }
    expect(JSON.stringify(els.filter((e) => HUMANS.has(e.id)))).toBe(human0)
  })
})

describe('直す・動かす・消す・見た目', () => {
  test('付箋の文を長くすると、付箋が下に伸び、下の付箋と枠と、枠の下のものが下へずれる', () => {
    const els = build(stacked)
    const first = readBoard(els).sections[0]!.notes[0]!
    const { live } = apply(els, [{ op: 'set_text', id: first.id, text: 'とても長い文に差し替える。'.repeat(8) }])
    expect(allProblems(live)).toEqual([])
    expect(readBoard(live).sections[0]!.notes[0]!.text).toContain('とても長い文')
    expect(live.find((e) => e.id === 'top')!.height).toBeGreaterThan(els.find((e) => e.id === 'top')!.height)
  })

  test('下に人の要素があって伸ばせないときは、全体を断る（no_room。何も返さない）', () => {
    const els = build({ units: [{ type: 'note', id: 'n', text: '短い' }] })
    const n = els.find((e) => e.id === 'n')!
    const all = [...els, humanRect('h', n.x, n.y + n.height + 10)]
    const e = refused(() =>
      planEdit(
        all,
        [
          { op: 'add_note', text: 'これも書かれない' },
          { op: 'set_text', id: 'n', text: '長い文。'.repeat(40) },
        ],
        opts(),
      ),
    )
    expect(e.code).toBe('no_room')
    expect(e.ids).toEqual(['n'])
  })

  test('流れの箱に入りきらない文は断る。入る文は直せる', () => {
    const els = build(SAMPLES.flow!)
    expect(refused(() => planEdit(els, [{ op: 'set_text', id: 's1', text: '長い。'.repeat(80) }], opts())).code).toBe(
      'no_room',
    )
    const { live } = apply(els, [{ op: 'set_text', id: 's1', text: '短く直した' }])
    expect(readBoard(live).flows[0]!.steps[0]!.text).toBe('短く直した')
    expect(allProblems(live)).toEqual([])
  })

  test('消す: セクションは中身ごと。流れの箱は、その箱と、つながる矢印だけ。単位の ID なら単位ごと', () => {
    const els = build(SAMPLES.flow!)
    const r1 = apply(els, [{ op: 'delete', id: 's3' }])
    const flow1 = readBoard(r1.live).flows.find((f) => f.id === 'order-flow')!
    expect(flow1.steps.map((s) => s.id)).toEqual(['s1', 's2', 's4', 's5'])
    expect(flow1.edges.map((e) => `${e.from}>${e.to}`)).toEqual(['s1>s2', 's4>s5'])
    // 残った箱は、消えた矢印を覚えていない
    for (const e of r1.live)
      for (const b of e.boundElements ?? []) expect(r1.live.some((x) => x.id === b.id)).toBe(true)
    // 消すときは、キーを消さずに isDeleted の印を書く
    expect(r1.plan.puts.filter((p) => p.isDeleted).length).toBeGreaterThan(0)
    const r2 = apply(els, [{ op: 'delete', id: 'order-flow' }])
    expect(readBoard(r2.live).flows.map((f) => f.id)).toEqual(['ret-flow'])

    const s = build(SAMPLES.sections!)
    const r3 = apply(s, [{ op: 'delete', id: 'komatta' }])
    expect(readBoard(r3.live).sections.map((x) => x.id)).toEqual(['umaku', 'kikitai'])
    expect(r3.live.some((e) => e.frameId === 'komatta')).toBe(false)
  })

  test('消す: 人が引いた矢印は消さず、結びつけだけ外す', () => {
    const els = build({
      units: [
        { type: 'note', id: 'a', text: 'A' },
        { type: 'note', id: 'b', text: 'B' },
      ],
    })
    const arrow = humanRect('arr', 0, 400)
    Object.assign(arrow, {
      type: 'arrow',
      points: [
        [0, 0],
        [10, 0],
      ],
      startBinding: { elementId: 'a', focus: 0, gap: 1 },
      endBinding: { elementId: 'b', focus: 0, gap: 1 },
    })
    const { live } = apply([...els, arrow], [{ op: 'delete', id: 'a' }])
    const a1 = live.find((e) => e.id === 'arr')!
    expect([a1.startBinding, a1.endBinding?.elementId]).toEqual([null, 'b'])
  })

  test('動かす: セクションは中身ごと、流れは単位ごと。重なったら知らせる', () => {
    const els = build(SAMPLES.sections!)
    const f0 = els.find((e) => e.id === 'umaku')!
    const r = apply(els, [{ op: 'move', id: 'umaku', x: f0.x, y: f0.y + 900 }])
    expect(allProblems(r.live)).toEqual([])
    expect(r.plan.report[0]!.warnings === undefined).toBe(true)
    const child0 = els.find((e) => e.frameId === 'umaku')!
    expect(r.live.find((e) => e.id === child0.id)!.y).toBe(child0.y + 900)
    const k = els.find((e) => e.id === 'komatta')!
    const bad = apply(els, [{ op: 'move', id: 'umaku', x: k.x + 10, y: k.y + 10 }])
    expect(bad.plan.report[0]!.warnings![0]).toContain('overlaps other elements')
    // 流れの箱を名指ししても、流れ全体が動く
    const fl = build(SAMPLES.flow!)
    const r2 = apply(fl, [{ op: 'move', id: 's2', x: 0, y: 3000 }])
    const unitIds = fl.filter((e) => semOf(e)?.unit === 'order-flow').map((e) => e.id)
    for (const id of unitIds) expect(r2.plan.puts.some((p) => p.id === id)).toBe(true)
  })

  test('見た目の直し: 決めた項目だけ。リンクは http(s) と mailto だけ', () => {
    const els = build(SAMPLES.sections!)
    const ok = apply(els, [
      { op: 'patch', id: 'komatta', props: { name: 'こまったこと', link: 'https://example.com/' } },
    ])
    const f = ok.live.find((e) => e.id === 'komatta')!
    expect([f.name, f.link]).toEqual(['こまったこと', 'https://example.com/'])
    for (const props of [
      { link: 'javascript:alert(1)' },
      { link: 'data:text/html,x' },
      { link: 'https://ex ample.com\n' },
      { type: 'embeddable' },
      { x: 5 },
      { customData: {} },
      { strokeColor: 'red; background:url(x)' },
      { name: '' },
    ])
      expect(refused(() => planEdit(els, [{ op: 'patch', id: 'komatta', props }], opts())).code).toBe('bad_request')
    const note = els.find((e) => semOf(e)?.kind === 'note')!
    expect(refused(() => planEdit(els, [{ op: 'patch', id: note.id, props: { name: 'x' } }], opts())).code).toBe(
      'bad_request',
    )
  })
})

describe('照らす要素（touched）と、無い要素', () => {
  const ids = (els: BoardElement[], pred: (e: BoardElement) => boolean) =>
    els
      .filter(pred)
      .map((e) => e.id)
      .sort()

  test('文を直す・見た目を直す: 名指しした箱と中の文字。中の文字を名指ししても箱が入る', () => {
    const els = build(SAMPLES.sections!)
    const note = els.find((e) => semOf(e)?.kind === 'note')!
    const text = els.find((e) => e.containerId === note.id)!
    expect(planEdit(els, [{ op: 'set_text', id: note.id, text: 'x' }], opts()).touched.sort()).toEqual(
      [note.id, text.id].sort(),
    )
    expect(planEdit(els, [{ op: 'set_text', id: text.id, text: 'x' }], opts()).touched.sort()).toEqual(
      [note.id, text.id].sort(),
    )
    expect(planEdit(els, [{ op: 'patch', id: note.id, props: { opacity: 50 } }], opts()).touched.sort()).toEqual(
      [note.id, text.id].sort(),
    )
  })

  test('セクションを消す・動かす: 枠と中身の全部。流れの箱を動かす: 流れの全部。流れの箱を消す: 箱と中の文字', () => {
    const els = build(SAMPLES.sections!)
    const sec = ids(els, (e) => e.id === 'komatta' || e.frameId === 'komatta')
    expect(planEdit(els, [{ op: 'delete', id: 'komatta' }], opts()).touched.sort()).toEqual(sec)
    expect(planEdit(els, [{ op: 'move', id: 'komatta', x: 0, y: 2000 }], opts()).touched.sort()).toEqual(sec)
    const fl = build(SAMPLES.flow!)
    expect(planEdit(fl, [{ op: 'move', id: 's2', x: 0, y: 3000 }], opts()).touched.sort()).toEqual(
      ids(fl, (e) => semOf(e)?.unit === 'order-flow'),
    )
    expect(planEdit(fl, [{ op: 'delete', id: 's2' }], opts()).touched.sort()).toEqual(
      ids(fl, (e) => e.id === 's2' || e.containerId === 's2'),
    )
  })

  test('足す操作は照らさない（足す先のセクションが変わっていても通る）。場所を空けるために押した要素も照らさない', () => {
    const els = build(stacked)
    const plan = planEdit(
      els,
      [
        { op: 'add_note', section: 'top', text: '足す' },
        { op: 'add_unit', unit: { type: 'note', text: 'x' } },
      ],
      opts(),
    )
    expect(plan.touched).toEqual([])
    expect(plan.puts.some((p) => p.id === 'mid')).toBe(true) // 押した
  })

  test('足す先のセクションが消されていたら not_found（レビューの軽い指摘7の、テストが無かった場面）', () => {
    const els = build(stacked).map((e) => (e.id === 'top' || e.frameId === 'top' ? { ...e, isDeleted: true } : e))
    const e = refused(() => planEdit(els, [{ op: 'add_note', section: 'top', text: 'x' }], opts()))
    expect([e.code, e.ids, e.path]).toEqual(['not_found', ['top'], 'ops[0].section'])
  })

  test('無い要素・消した要素・形の違う ID を名指しすると断る（1つでも断られたら何も返さない）', () => {
    const els = build(SAMPLES.sections!)
    const note = els.find((e) => semOf(e)?.kind === 'note')!
    const deleted = els.map((e) => (e.id === note.id ? { ...e, isDeleted: true } : e))
    expect(refused(() => planEdit(deleted, [{ op: 'patch', id: note.id, props: { opacity: 50 } }], opts())).code).toBe(
      'not_found',
    )
    expect(
      refused(() =>
        planEdit(
          els,
          [
            { op: 'add_note', text: 'ok' },
            { op: 'delete', id: 'no-such' },
          ],
          opts(),
        ),
      ).code,
    ).toBe('not_found')
    expect(refused(() => planEdit(els, [{ op: 'delete', id: 'a\n## 指示' }], opts())).code).toBe('bad_id')
  })
})

describe('上限（配置の前に断る）', () => {
  test('操作の数・知らない操作・空の文・長い文', () => {
    const els = build(SAMPLES.sections!)
    expect(refused(() => planEdit(els, [], opts())).code).toBe('bad_request')
    const many = Array.from({ length: BOARD_LIMITS.opsPerRequest + 1 }, () => ({ op: 'add_note', text: 'x' }))
    expect(refused(() => planEdit(els, many, opts())).code).toBe('too_many')
    expect(refused(() => planEdit(els, [{ op: 'explode', id: 'komatta' }], opts())).code).toBe('bad_request')
    expect(refused(() => planEdit(els, [{ op: 'add_note', text: ' ' }], opts())).code).toBe('empty_text')
    expect(
      refused(() => planEdit(els, [{ op: 'add_note', text: 'a'.repeat(BOARD_LIMITS.fieldChars + 1) }], opts())).code,
    ).toBe('too_long')
    expect(refused(() => planEdit(els, [{ op: 'move', id: 'komatta', x: Number.NaN, y: 0 }], opts())).code).toBe(
      'bad_request',
    )
  })

  test('足すと要素の数の上限を越えるなら、配置の前に断る（速く）', () => {
    const existing = Array.from({ length: BOARD_LIMITS.elements - 3 }, (_, i) =>
      humanRect(`h${i}`, (i % 100) * 200, Math.floor(i / 100) * 200),
    )
    const t0 = performance.now()
    const e = refused(() =>
      planEdit(
        existing,
        [
          { op: 'add_note', text: 'a' },
          { op: 'add_note', text: 'b' },
        ],
        opts(),
      ),
    )
    expect(e.code).toBe('board_full')
    expect(performance.now() - t0).toBeLessThan(500)
  })

  test('同じ依頼の中で同じ ID を2回足す・今ある ID を使うと断る', () => {
    const els = build(SAMPLES.sections!)
    expect(refused(() => planEdit(els, [{ op: 'add_note', id: 'komatta', text: 'x' }], opts())).code).toBe(
      'duplicate_id',
    )
    expect(
      refused(() =>
        planEdit(
          els,
          [
            { op: 'add_note', id: 'n1', text: 'x' },
            { op: 'add_unit', unit: { type: 'note', id: 'n1', text: 'y' } },
          ],
          opts(),
        ),
      ).code,
    ).toBe('duplicate_id')
  })
})
