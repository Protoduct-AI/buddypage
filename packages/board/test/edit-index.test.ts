// T3a-3 レビュー1回目（中）: 1つのセクションに付箋を足し続けても、重なり順の印（index）が伸び続けない。
// 前は、いつもフレームのすぐ下の同じ隙間に印を作り、約 600 回で 122 字（部屋の決まりは 128 字まで）になって、
// 以後そのセクションに足せなかった。今は 24 字を越えたら、そのセクションの印を振り直す。
import { describe, expect, test } from 'bun:test'
import { generateKeyBetween } from 'fractional-indexing'
import { byIndex, isUntouched, seededRng } from '../src/elements'
import { INDEX_REBUILD_LEN, planEdit } from '../src/edit'
import { layoutBoard } from '../src/layout'
import { checkElement, semOf } from '../src/rules'
import type { BoardElement } from '../src/types'

function applyPlan(els: BoardElement[], puts: BoardElement[]): BoardElement[] {
  const map = new Map(els.map((e) => [e.id, e]))
  for (const p of puts) map.set(p.id, p)
  return [...map.values()]
}

/** フレームの中身がフレームより後ろ（印が小さい）、印が全部ちがう、決まりの形。 */
function indexRules(els: BoardElement[]): string[] {
  const bad: string[] = []
  const seen = new Set<string>()
  for (const e of els) {
    if (typeof e.index !== 'string') continue
    if (seen.has(e.index)) bad.push(`dup ${e.index}`)
    seen.add(e.index)
    if (checkElement(e, e.id).length) bad.push(`rules ${e.id}`)
  }
  const byId = new Map(els.map((e) => [e.id, e]))
  for (const e of els) {
    if (e.isDeleted || typeof e.frameId !== 'string') continue
    const f = byId.get(e.frameId)
    if (f && !f.isDeleted && String(e.index) >= String(f.index)) bad.push(`above frame ${e.id}`)
  }
  return bad
}

describe('重なり順の印が伸び続けない', () => {
  test('1つのセクションに 1,000 回、1枚ずつ足しても、印は短いまま（断られない）。中身の順・位置は変わらない', () => {
    let els = layoutBoard(
      {
        layout: { type: 'column' },
        units: [
          { type: 'section', id: 'sec_a', title: 'A', notes: ['a1', 'a2'] },
          { type: 'section', id: 'sec_b', title: 'B', notes: ['b1'] },
          { type: 'note', id: 'solo', text: 'solo' },
        ],
      },
      { rng: seededRng(1), now: 1 },
    ).elements
    const rng = seededRng(2)
    let rebuilt = 0
    let longest = 0
    for (let i = 0; i < 1000; i++) {
      const before = new Map(els.map((e) => [e.id, e]))
      const order = els
        .filter((e) => e.frameId === 'sec_a' && !e.isDeleted)
        .sort(byIndex)
        .map((e) => e.id)
      const known = new Set(order)
      const plan = planEdit(els, [{ op: 'add_note', section: 'sec_a', text: `n${i}` }], { rng, now: 2 + i })
      els = applyPlan(els, plan.puts)
      const re = plan.puts.filter((p) => before.has(p.id) && before.get(p.id)?.index !== p.index)
      if (re.length > 0) {
        rebuilt++
        // 振り直しは、印だけ（位置・大きさ・置いた位置の記録はそのまま。押されたものは位置も変わるので除く）
        for (const p of re) {
          const b = before.get(p.id) as BoardElement
          if (b.x === p.x && b.y === p.y) {
            expect(semOf(p)?.placed).toEqual(semOf(b)?.placed)
            expect(isUntouched(p)).toBe(isUntouched(b))
          }
        }
      }
      // 前からあった中身の順は変わらない
      const after = els
        .filter((e) => e.frameId === 'sec_a' && !e.isDeleted && known.has(e.id))
        .sort(byIndex)
        .map((e) => e.id)
      expect(after).toEqual(order)
      for (const e of els) longest = Math.max(longest, String(e.index ?? '').length)
    }
    expect(longest).toBeLessThanOrEqual(INDEX_REBUILD_LEN + 8)
    expect(rebuilt).toBeGreaterThan(0)
    expect(indexRules(els)).toEqual([])
    // ほかのセクションと付箋の印は触らない
    expect(
      els
        .filter((e) => e.frameId === 'sec_b' || e.id === 'sec_b' || e.id === 'solo')
        .every((e) => String(e.index).length < 8),
    ).toBe(true)
  }, 120_000)

  test('100 枚ずつの依頼を続けても同じ。人が動かした付箋は、振り直しで動いたことにならない', () => {
    let els = layoutBoard(
      { units: [{ type: 'section', id: 's', title: 'S', notes: ['x', 'y'] }] },
      { rng: seededRng(3), now: 1 },
    ).elements
    // 人が付箋を枠の中で少し動かす
    const n = els.find((e) => semOf(e)?.kind === 'note') as BoardElement
    els = els.map((e) => (e.id === n.id ? { ...e, x: e.x + 4, version: 2 } : e))
    for (let r = 0; r < 12; r++) {
      const plan = planEdit(
        els,
        Array.from({ length: 100 }, (_, i) => ({ op: 'add_note', section: 's', text: `r${r}-${i}` })),
        { rng: seededRng(10 + r), now: 2 },
      )
      els = applyPlan(els, plan.puts)
      expect(indexRules(els)).toEqual([])
      const moved = els.find((e) => e.id === n.id) as BoardElement
      expect(isUntouched(moved)).toBe(false)
      expect(moved.x).toBe(n.x + 4)
    }
    expect(Math.max(...els.map((e) => String(e.index).length))).toBeLessThanOrEqual(INDEX_REBUILD_LEN + 8)
  }, 60_000)

  // レビュー2回目（中）: 外の印の隙間が狭い（人の要素が枠のすぐ上と、中身のすぐ下にある）と、前は足すたびに振り直していた。
  test('外の印の隙間が狭くても、足すたびに振り直さない（1,000 回で既存の要素の書き直しが少ない）。印は 128 字を越えない', () => {
    let els = layoutBoard(
      { units: [{ type: 'section', id: 'sec', title: 'S', notes: ['a', 'b'] }] },
      { rng: seededRng(5), now: 1 },
    ).elements
    const frame = els.find((e) => e.id === 'sec') as BoardElement
    const kids = els
      .filter((e) => e.frameId === 'sec')
      .map((e) => String(e.index))
      .sort()
    // 人の要素 H（枠のすぐ上）と L（中身のいちばん下のすぐ下）を、400 回ずつ詰めて長い印にする
    const h = String(frame.index)
    let hiNext = generateKeyBetween(String(frame.index), null)
    for (let i = 0; i < 400; i++) hiNext = generateKeyBetween(h, hiNext)
    const l = String(kids[0])
    let loPrev = generateKeyBetween(null, l)
    for (let i = 0; i < 400; i++) loPrev = generateKeyBetween(loPrev, l)
    const human = (id: string, index: string, x: number) =>
      ({
        ...(els.find((e) => e.type === 'rectangle') as BoardElement),
        id,
        index,
        x,
        y: 50_000,
        frameId: null,
        customData: undefined,
        boundElements: null,
      }) as BoardElement
    els = [...els, human('H', hiNext, 50_000), human('L', loPrev, 60_000)]
    expect(hiNext.length).toBeGreaterThan(40)
    expect(loPrev.length).toBeGreaterThan(40)
    const rng = seededRng(6)
    let rewrites = 0
    let rebuilds = 0
    for (let i = 0; i < 1000; i++) {
      const before = new Map(els.map((e) => [e.id, e]))
      const plan = planEdit(els, [{ op: 'add_note', section: 'sec', text: `n${i}` }], { rng, now: 2 })
      const n = plan.puts.filter((p) => before.has(p.id) && before.get(p.id)?.index !== p.index).length
      rewrites += n
      if (n > 0) rebuilds++
      els = applyPlan(els, plan.puts)
    }
    expect(indexRules(els)).toEqual([])
    expect(Math.max(...els.map((e) => String(e.index).length))).toBeLessThanOrEqual(128)
    // 前は 300 回で 58,527 個（1回約 195 個、足すたびに振り直し）。今は、印が端より 12 字長くなったときだけ
    expect(rebuilds).toBeGreaterThan(0)
    expect(rebuilds).toBeLessThan(20)
    expect(rewrites).toBeLessThan(15_000)
    // 人の要素の印は触らない
    expect(els.find((e) => e.id === 'H')?.index).toBe(hiNext)
    expect(els.find((e) => e.id === 'L')?.index).toBe(loPrev)
  }, 60_000)

  // レビュー2回目（軽）: 人が中身の間に挟んだ要素、枠より上へ出した中身の、重なりの順を変えない。
  test('人が中身の間に挟んだ要素と、枠より上へ出した中身があっても、全部の要素の互いの順は振り直しの前後で同じ', () => {
    let els = layoutBoard(
      { units: [{ type: 'section', id: 'sec', title: 'S', notes: ['1', '2', '3', '4'] }] },
      { rng: seededRng(7), now: 1 },
    ).elements
    const kids = els.filter((e) => e.frameId === 'sec').sort(byIndex)
    const frame = els.find((e) => e.id === 'sec') as BoardElement
    // X を中身1（箱と文字）と中身2の間に
    const xIndex = generateKeyBetween(String(kids[1]?.index), String(kids[2]?.index))
    const rect = els.find((e) => e.type === 'rectangle') as BoardElement
    els.push({
      ...rect,
      id: 'X',
      index: xIndex,
      x: 70_000,
      y: 0,
      frameId: null,
      customData: undefined,
      boundElements: null,
    } as BoardElement)
    // 中身4（いちばん前の中身の箱と文字）を、人が枠より上へ出す（frameId は付いたまま）
    const top2 = kids.slice(-2).map((e) => e.id)
    let up = String(frame.index)
    els = els.map((e) => {
      if (!top2.includes(e.id)) return e
      up = generateKeyBetween(up, null)
      return { ...e, index: up }
    })
    const orderOf = (list: BoardElement[], ids: Set<string>) =>
      list
        .filter((e) => ids.has(e.id))
        .sort(byIndex)
        .map((e) => e.id)
    const old = new Set(els.map((e) => e.id))
    const want = orderOf(els, old)
    const rng = seededRng(8)
    let rebuilt = 0
    for (let i = 0; i < 400; i++) {
      const before = new Map(els.map((e) => [e.id, e.index]))
      const plan = planEdit(els, [{ op: 'add_note', section: 'sec', text: `n${i}` }], { rng, now: 2 })
      if (plan.puts.some((p) => before.has(p.id) && before.get(p.id) !== p.index)) rebuilt++
      els = applyPlan(els, plan.puts)
      expect([i, orderOf(els, old)]).toEqual([i, want])
    }
    expect(rebuilt).toBeGreaterThan(0)
    // 枠より上へ出した中身は、枠より上のまま
    const f = String(els.find((e) => e.id === 'sec')?.index)
    for (const id of top2) expect(String(els.find((e) => e.id === id)?.index) > f).toBe(true)
  }, 60_000)

  // レビュー3回目（軽）: 枠のすぐ下に、長い印の消した要素があっても、足すたびに振り直さない（前は 600 回で 600 回振り直した）。
  test('枠のすぐ下に長い印の消した要素があっても、振り直しは毎回走らない。消した要素と同じ印も作らない', () => {
    let els = layoutBoard(
      { units: [{ type: 'section', id: 'sec', title: 'S', notes: ['a', 'b'] }] },
      { rng: seededRng(9), now: 1 },
    ).elements
    const frame = els.find((e) => e.id === 'sec') as BoardElement
    const top = els
      .filter((e) => e.frameId === 'sec')
      .map((e) => String(e.index))
      .sort()
      .at(-1) as string
    let k = top
    for (let i = 0; i < 400; i++) k = generateKeyBetween(k, String(frame.index))
    expect(k.length).toBeGreaterThan(60)
    const rect = els.find((e) => e.type === 'rectangle') as BoardElement
    els.push({
      ...rect,
      id: 'D',
      index: k,
      x: 80_000,
      frameId: null,
      customData: undefined,
      boundElements: null,
      isDeleted: true,
    } as BoardElement)
    const rng = seededRng(10)
    let rebuilds = 0
    for (let i = 0; i < 600; i++) {
      const before = new Map(els.map((e) => [e.id, e.index]))
      const plan = planEdit(els, [{ op: 'add_note', section: 'sec', text: `n${i}` }], { rng, now: 2 })
      if (plan.puts.some((p) => before.has(p.id) && before.get(p.id) !== p.index)) rebuilds++
      els = applyPlan(els, plan.puts)
      // ときどき、足したばかりの付箋を消す（消した要素の印が、次に作る印と同じにならないこと）
      if (i % 7 === 3) {
        const last = plan.puts.filter((p) => !before.has(p.id))
        els = els.map((e) => (last.some((l) => l.id === e.id) ? { ...e, isDeleted: true } : e))
      }
    }
    expect(indexRules(els)).toEqual([])
    expect(rebuilds).toBeLessThan(20)
    expect(Math.max(...els.filter((e) => !e.isDeleted).map((e) => String(e.index).length))).toBeLessThanOrEqual(
      INDEX_REBUILD_LEN + 8,
    )
    expect(els.find((e) => e.id === 'D')?.index).toBe(k)
  }, 60_000)
})
