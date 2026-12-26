// アイコン（絵文字の替わりの線のアイコン）: 名前の一覧、頼み方の確かめ、配置（文字に重ならない、数が合う）、
// 直し（足す・文を直す・消す）、読み取り、部屋の決まり（印と要素の形）。
import { describe, expect, test } from 'bun:test'
import { checkLayout } from '../src/check'
import { bbox, INK, INK_SUB, NOTE_COLORS, PAPER, seededRng, STICKY_TEXT } from '../src/elements'
import { type EditOp, planEdit } from '../src/edit'
import { ICON_STROKES } from '../src/icons.generated'
import { BOARD_ICON_NAMES, iconElements, iconStrokeCount, isIconName } from '../src/icons'
import { layoutBoard, makeCtx } from '../src/layout'
import { outlineToText, readBoard } from '../src/read'
import { BoardRequestError, checkBoardRequest, elementCountOf } from '../src/request'
import { checkElement, isSem, semOf } from '../src/rules'
import type { BoardElement, BoardRequest } from '../src/types'
import { allProblems } from './helpers/problems'

const build = (req: BoardRequest, seed = 3) => layoutBoard(req, { rng: seededRng(seed), now: 1 }).elements
const icons = (els: readonly BoardElement[]) => els.filter((e) => semOf(e)?.kind === 'icon' && !e.isDeleted)

function refused(fn: () => unknown): BoardRequestError {
  try {
    fn()
  } catch (e) {
    if (e instanceof BoardRequestError) return e
    throw e
  }
  throw new Error('断られなかった')
}

/** WCAG の相対輝度と、2色の差の比。 */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x! + 0.05) / (y! + 0.05)
}

const full: BoardRequest = {
  title: 'アイコンつきのボード',
  titleIcon: 'rocket',
  units: [
    {
      type: 'section',
      id: 'sec',
      title: '考え',
      icon: 'idea',
      color: 'yellow',
      notes: [{ text: '短い', icon: 'star' }, '印なし', { text: '長い文の付箋。'.repeat(8), icon: 'warning' }],
    },
    { type: 'note', id: 'solo', text: 'ひとつだけ', icon: 'check', color: 'blue' },
    {
      type: 'flow',
      id: 'fl',
      title: '流れ',
      steps: [{ text: '集める', icon: 'search' }, '分ける', { text: 'まとめて送る', icon: 'mail', color: 'green' }],
    },
    {
      type: 'timeline',
      id: 'tl',
      items: [
        { date: '4月', title: '始める', icon: 'flag' },
        { date: '5月', title: 'ふり返る', owner: 'チーム' },
      ],
    },
  ],
}

describe('アイコンの一覧', () => {
  test('40〜60個で、名前は英小文字と -、線は1〜8本、点は 24×24 の中', () => {
    expect(BOARD_ICON_NAMES.length).toBeGreaterThanOrEqual(40)
    expect(BOARD_ICON_NAMES.length).toBeLessThanOrEqual(60)
    for (const name of BOARD_ICON_NAMES) {
      expect(name).toMatch(/^[a-z][a-z-]*$/)
      expect(isIconName(name)).toBe(true)
      const strokes: readonly (readonly number[])[] = ICON_STROKES[name]
      expect(strokes.length).toBe(iconStrokeCount(name))
      expect(strokes.length).toBeGreaterThanOrEqual(1)
      expect(strokes.length).toBeLessThanOrEqual(8)
      for (const s of strokes) {
        expect(s.length % 2).toBe(0)
        expect(s.length).toBeGreaterThanOrEqual(4)
        for (const v of s) {
          expect(v).toBeGreaterThanOrEqual(-0.5)
          expect(v).toBeLessThanOrEqual(24.5)
        }
      }
    }
    expect(isIconName('rocket')).toBe(true)
    expect(isIconName('Rocket')).toBe(false)
    expect(isIconName('🚀')).toBe(false)
    expect(isIconName('constructor')).toBe(false)
    expect(isIconName('__proto__')).toBe(false)
  })

  test('アイコンの色は、置く地と 3:1 以上の差がある（WCAG の図の決まり）', () => {
    for (const bg of Object.values(NOTE_COLORS)) expect(contrast(STICKY_TEXT, bg)).toBeGreaterThanOrEqual(3)
    expect(contrast(INK, PAPER)).toBeGreaterThanOrEqual(3)
    expect(contrast(INK_SUB, PAPER)).toBeGreaterThanOrEqual(3)
  })

  test('アイコンの要素は、部屋の決まりに合う線（画像ではない）', () => {
    const ctx = makeCtx({ rng: seededRng(1), now: 1 })
    for (const name of BOARD_ICON_NAMES) {
      const els = iconElements(ctx, name, { x: 10, y: 20, size: 24 }, { color: INK, sem: { unit: 'u', box: 'b' } })
      expect(els.length).toBe(iconStrokeCount(name))
      for (const e of els) {
        expect(e.type).toBe('line')
        expect(checkElement(e, e.id)).toEqual([])
        expect(e.points![0]).toEqual([0, 0])
        expect(e.strokeColor).toBe(INK)
        expect(e.backgroundColor).toBe('transparent')
        const s = semOf(e)!
        expect(s.kind).toBe('icon')
        expect(s.icon).toBe(name)
        expect(s.box).toBe('b')
        // 24 の枠の中
        const b = bbox(e)
        expect(b.x).toBeGreaterThanOrEqual(10 - 0.5)
        expect(b.y).toBeGreaterThanOrEqual(20 - 0.5)
        expect(b.x + b.w).toBeLessThanOrEqual(34 + 0.5)
        expect(b.y + b.h).toBeLessThanOrEqual(44 + 0.5)
      }
    }
  })

  test('印の決まり: icon の名前は icon の印だけ。知らない名前は断る', () => {
    const placed = [0, 0, 1, 1]
    expect(isSem({ kind: 'icon', unit: 'u', box: 'b', icon: 'star', placed })).toBe(true)
    expect(isSem({ kind: 'icon', unit: 'u', box: 'b', icon: 'nope', placed })).toBe(false)
    expect(isSem({ kind: 'icon', unit: 'u', box: 'b', icon: 'constructor', placed })).toBe(false)
    expect(isSem({ kind: 'icon', unit: 'u', box: 'b', placed })).toBe(false)
    expect(isSem({ kind: 'note', unit: 'u', icon: 'star', placed })).toBe(false)
  })
})

describe('頼み方の確かめ', () => {
  test('知らないアイコンは、使える名前を並べて断る', () => {
    const e = refused(() => checkBoardRequest({ units: [{ type: 'note', text: 'a', icon: 'unicorn' }] as never }))
    expect(e.code).toBe('bad_request')
    expect(e.path).toBe('units[0].icon')
    expect(e.message).toContain('unicorn')
    for (const name of ['idea', 'rocket', 'check', 'refresh']) expect(e.fix).toContain(name)
  })

  test('絵文字や、文字列でないアイコンも断る', () => {
    expect(refused(() => checkBoardRequest({ units: [{ type: 'note', text: 'a', icon: '🚀' }] as never })).path).toBe(
      'units[0].icon',
    )
    expect(
      refused(() =>
        checkBoardRequest({ units: [{ type: 'section', title: 's', notes: [{ text: 'a', icon: 3 }] }] as never }),
      ).path,
    ).toBe('units[0].notes[0].icon')
    expect(
      refused(() => checkBoardRequest({ units: [{ type: 'flow', steps: [{ text: 'a', icon: 'x-ray' }] }] as never }))
        .path,
    ).toBe('units[0].steps[0].icon')
    expect(
      refused(() =>
        checkBoardRequest({ units: [{ type: 'timeline', items: [{ date: 'd', title: 't', icon: 'no' }] }] as never }),
      ).path,
    ).toBe('units[0].items[0].icon')
  })

  test('題のアイコンは、題が要る', () => {
    const e = refused(() => checkBoardRequest({ titleIcon: 'star', units: [] }))
    expect(e.path).toBe('titleIcon')
    expect(checkBoardRequest({ title: '題', titleIcon: 'star', units: [] }).request.titleIcon).toBe('star')
  })

  test('数えた要素の数は、置いた数と同じ（線の数を足す）', () => {
    const { elements } = checkBoardRequest(full)
    expect(build(full).length).toBe(elements)
    const { request } = checkBoardRequest(full)
    const n = request.units.reduce((a, u) => a + elementCountOf(u), 1 + iconStrokeCount('rocket'))
    expect(n).toBe(elements)
  })
})

describe('配置', () => {
  test('アイコンつきでも、重ならず、はみ出さない（アイコンと文字も重ならない）', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const els = build(full, seed)
      expect(allProblems(els)).toEqual([])
      for (const e of els) expect(checkElement(e, e.id)).toEqual([])
    }
  })

  test('付箋・箱のアイコンは、文の上で、箱の中。色は文と同じ', () => {
    const els = build(full)
    const byId = new Map(els.map((e) => [e.id, e]))
    for (const owner of ['solo', 'sec']) expect(icons(els).some((e) => semOf(e)!.box === owner)).toBe(true)
    for (const e of icons(els)) {
      const s = semOf(e)!
      const box = byId.get(s.box!)!
      const ib = bbox(e)
      if (box.type === 'rectangle') {
        const bb = bbox(box)
        expect(ib.x).toBeGreaterThanOrEqual(bb.x)
        expect(ib.y).toBeGreaterThanOrEqual(bb.y)
        expect(ib.x + ib.w).toBeLessThanOrEqual(bb.x + bb.w)
        expect(ib.y + ib.h).toBeLessThanOrEqual(bb.y + bb.h)
        const text = els.find((t) => t.containerId === box.id)
        if (text) {
          expect(ib.y + ib.h).toBeLessThanOrEqual(text.y)
          expect(e.strokeColor).toBe(text.strokeColor)
          // 人が箱を動かしても、いっしょに動く（同じ組）
          expect(e.groupIds).toEqual(box.groupIds)
        }
      }
      if (box.type === 'frame') expect(e.frameId).toBe(box.id)
    }
  })

  test('検査は、アイコンを文字に重ねると「重なり」を出す', () => {
    const els = structuredClone(build(full))
    const solo = els.find((e) => e.id === 'solo')!
    const text = els.find((e) => e.containerId === 'solo')!
    for (const e of icons(els)) if (semOf(e)!.box === 'solo') e.y += text.y - solo.y
    expect(checkLayout(els).some((p) => p.kind === 'overlap')).toBe(true)
  })

  test('題のアイコンは、題の文字の左で、重ならない', () => {
    const els = build(full)
    const title = els.find((e) => semOf(e)?.kind === 'title')!
    const ti = icons(els).filter((e) => semOf(e)!.box === title.id)
    expect(ti.length).toBe(iconStrokeCount('rocket'))
    for (const e of ti) {
      expect(bbox(e).x + bbox(e).w).toBeLessThanOrEqual(title.x)
      expect(e.groupIds).toEqual(title.groupIds)
    }
  })
})

describe('直し', () => {
  const opts = () => ({ rng: seededRng(9), now: 2 })
  function apply(els: BoardElement[], ops: EditOp[]) {
    const plan = planEdit(els, ops, opts())
    for (const p of plan.puts) expect(checkElement(p, p.id)).toEqual([])
    const map = new Map(els.map((e) => [e.id, e]))
    for (const p of plan.puts) map.set(p.id, p)
    return [...map.values()].filter((e) => !e.isDeleted)
  }

  test('add_note でアイコンつきの付箋を足せる（セクションの中にも、外にも）', () => {
    const base = build(full)
    const live = apply(base, [
      { op: 'add_note', section: 'sec', text: '足した', icon: 'heart', id: 'added' },
      { op: 'add_note', text: '外に足した', icon: 'bell', id: 'out' },
    ])
    expect(allProblems(live)).toEqual([])
    const added = icons(live).filter((e) => semOf(e)!.box === 'added')
    expect(added.length).toBe(iconStrokeCount('heart'))
    for (const e of added) expect(e.frameId).toBe('sec')
    expect(icons(live).filter((e) => semOf(e)!.box === 'out').length).toBe(iconStrokeCount('bell'))
  })

  test('add_note の知らないアイコンは、名前を並べて断る', () => {
    const e = refused(() => planEdit(build(full), [{ op: 'add_note', text: 'a', icon: 'nope' as never }], opts()))
    expect(e.path).toBe('ops[0].icon')
    expect(e.fix).toContain('rocket')
  })

  test('set_text で文が伸びても、アイコンは文の上に付いていき、重ならない', () => {
    const base = build(full)
    const live = apply(base, [{ op: 'set_text', id: 'solo', text: 'とても長い文にする。'.repeat(10) }])
    expect(allProblems(live)).toEqual([])
    const text = live.find((e) => e.containerId === 'solo')!
    for (const e of icons(live).filter((x) => semOf(x)!.box === 'solo')) {
      expect(bbox(e).y + bbox(e).h).toBeLessThanOrEqual(text.y)
    }
  })

  test('付箋を消すと、アイコンも消える。動かすと、いっしょに動く', () => {
    const base = build(full)
    const gone = apply(base, [{ op: 'delete', id: 'solo' }])
    expect(icons(gone).some((e) => semOf(e)!.box === 'solo')).toBe(false)
    const before = icons(base).filter((e) => semOf(e)!.box === 'solo')
    const solo = base.find((e) => e.id === 'solo')!
    const moved = apply(base, [{ op: 'move', id: 'solo', x: solo.x + 400, y: solo.y + 300 }])
    for (const e of before) {
      const m = moved.find((x) => x.id === e.id)!
      expect(m.x - e.x).toBeCloseTo(400)
      expect(m.y - e.y).toBeCloseTo(300)
    }
  })

  test('アイコンの線を名指しして消すと、そのアイコンの線が全部消える（付箋は残る）', () => {
    const base = build(full)
    const one = icons(base).find((e) => semOf(e)!.box === 'solo')!
    const live = apply(base, [{ op: 'delete', id: one.id }])
    expect(icons(live).some((e) => semOf(e)!.box === 'solo')).toBe(false)
    expect(live.some((e) => e.id === 'solo')).toBe(true)
  })
})

describe('読み取り', () => {
  test('アイコンは、付けた相手の icon として読み、線としては数えない', () => {
    const o = readBoard(build(full))
    expect(o.titleIcon).toBe('rocket')
    expect(o.sections[0]!.icon).toBe('idea')
    expect(o.sections[0]!.notes.map((n) => n.icon)).toEqual(['star', undefined, 'warning'])
    expect(o.notes[0]!.icon).toBe('check')
    expect(o.flows[0]!.steps.map((s) => s.icon)).toEqual(['search', undefined, 'mail'])
    expect(o.timelines[0]!.items.map((i) => i.icon)).toEqual(['flag', undefined])
    expect(o.other.line ?? 0).toBe(0)
    const text = outlineToText(o)
    expect(text).toContain('(icon: rocket)')
    expect(text).toContain('## Section: 考え (icon: idea)')
    expect(text).toContain('(icon: star): 短い')
  })

  test('相手が無いアイコンの線は、ふつうの線として数える', () => {
    const els = build(full).filter((e) => e.id !== 'solo' && e.containerId !== 'solo')
    const o = readBoard(els)
    expect(o.other.line).toBe(iconStrokeCount('check'))
  })
})
