// TQ-11: MCP の slides_create・slides_edit・slides_read で、ノート・章・本文の表とグラフを扱う（SPEC_parity_v02 10章 TQ-11、S1）。
// 本物の `/mcp` の入口に、本物の部屋（room.ts を偽の実行環境に載せたもの）をつなぐ。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { seedArtifact, seedCast } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { editSlidesRoom } from '../slides/ops/room-edit'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { closeHtmlGate, shutHtmlGate } from '../test/html-gate'
import { makeMcpWorld } from '../test/mcp-kit'
import type { SessionPerson } from '../types'

const Room = await loadRoomClass(mock.module)
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

async function setup() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({ ROOM: rooms.binding, FILES: r2, RL_WRITE: { limit: async () => ({ success: true }) } })
  const owner = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
  const call = async (tool: string, args: Record<string, unknown>) => {
    const r = await w.callTool(owner, tool, args)
    return { data: r.data as Loose, error: r.error as Loose }
  }
  const room = async (id = deck) =>
    (await readRoom({ ROOM: rooms.binding }, id, { userId: cast.owner, kind: 'slides' })) as Loose
  const person = async (body: Record<string, unknown>, id = deck) =>
    (await editSlidesRoom({ ROOM: rooms.binding }, id, session(cast.owner), body)) as { status: number; body: Loose }
  return { w, cast, deck, call, room, person }
}

const TABLE = '| Region | Sales |\n| --- | --- |\n| Tokyo | 120 |\n| Osaka | 80 |'
const CHART = '```chart\ntype: bar\n| Month | Tokyo | Osaka |\n| --- | --- | --- |\n| Jan | 120 | 80 |\n```'

/** S1: ノート・表・グラフ・章を含む10枚。 */
const TEN = [
  {
    layout: 'title',
    slots: { title: '2027 年の計画', subtitle: '営業部' },
    notes: 'あいさつをする',
    chapter: 'はじめに',
  },
  { layout: 'content', slots: { title: '1. 売上の中身', body: TABLE }, notes: '表の **数字** を読む', chapter: '売上' },
  { layout: 'content', slots: { title: '月ごと', body: CHART }, notes: '- 東京が強い\n- 大阪は伸びた' },
  { layout: 'two_column', slots: { title: '比べる', body: TABLE, body2: CHART } },
  { layout: 'section', slots: { title: '2. 来年' }, chapter: '来年' },
  { layout: 'content', slots: { title: '目標', body: '- 新規 10 社\n- 継続 95%' }, notes: '目標の根拠を話す' },
  { layout: 'content', slots: { title: '体制', body: '3 人から 5 人に増やす。' } },
  {
    layout: 'two_column',
    slots: { title: '前と後', body: '- 前', body2: '- 後' },
    notes: '[資料](https://example.com)',
  },
  { layout: 'content', slots: { title: '予定', body: '1. 1月\n2. 4月' }, chapter: 'まとめ' },
  { layout: 'section', slots: { title: 'ありがとうございました' }, notes: '質問を受ける' },
]

describe('S1: one slides_create with notes, tables, charts and chapters reads back the same', () => {
  test('10 slides go in with one call; slides_read returns the same slots, notes and chapters; the room holds them', async () => {
    const s = await setup()
    const made = await s.call('slides_create', { title: '計画', slides: TEN })
    expect(made.error).toBeNull()
    expect(made.data.slides).toHaveLength(10)
    // グラフは描けると判る。本文いっぱいのグラフも、高さの見積もり（@app/slides の fit。幅の半分と欄の高さの 6 割の小さい方、TQ-12）で入りきる。
    expect(made.data.warnings ?? []).toEqual([])
    const read = await s.call('slides_read', { id: made.data.id })
    expect(read.error).toBeNull()
    const r = read.data
    expect(r.count).toBe(10)
    expect(r.slides.map((x: Loose) => x.layout)).toEqual(TEN.map((x) => x.layout))
    TEN.forEach((want, i) => {
      const got = r.slides[i]
      const slots = Object.fromEntries(got.slots.map((x: Loose) => [x.name, x.markdown]))
      const expected: Record<string, string> = { ...want.slots }
      if (expected.title === '1. 売上の中身') expected.title = '1\\. 売上の中身'
      if (expected.title === '2. 来年') expected.title = '2\\. 来年'
      expect(slots).toEqual(expected)
      if (want.notes) expect(got.notes).toEqual({ version: expect.any(Number), markdown: want.notes })
      else expect(got.notes).toBeUndefined()
      if (want.chapter) expect(got.chapter).toBe(want.chapter)
      else expect(got.chapter).toBeUndefined()
    })
    expect(r.chapters).toEqual([
      { title: 'はじめに', first_slide: r.slides[0].id, count: 1 },
      { title: '売上', first_slide: r.slides[1].id, count: 3 },
      { title: '来年', first_slide: r.slides[4].id, count: 4 },
      { title: 'まとめ', first_slide: r.slides[8].id, count: 2 },
    ])
    // 部屋に、表とグラフがそのまま入った。
    const st = await s.room(made.data.id)
    const body = st.slides[1].slots.find((x: Loose) => x.name === 'body')
    expect(body.nodes[0].type).toBe('table')
    const chart = st.slides[2].slots.find((x: Loose) => x.name === 'body')
    expect(JSON.stringify(chart.nodes)).toContain('chart')
    expect(st.slides[0].chapter).toBe('はじめに')
    expect(JSON.stringify(st.slides[1].notes.nodes)).toContain('数字')
  })

  test('limits: a table over the size, two charts in a slot, a too long chapter and too long notes are refused; nothing is made', async () => {
    const s = await setup()
    const wide = `| ${'a | '.repeat(6)}\n|${'---|'.repeat(6)}\n| ${'1 | '.repeat(6)}`
    for (const slide of [
      { layout: 'content', slots: { title: 't', body: wide } },
      { layout: 'content', slots: { title: 't', body: `${CHART}\n\n${CHART}` } },
      { layout: 'content', slots: { title: 't' }, chapter: 'x'.repeat(81) },
      { layout: 'content', slots: { title: 't' }, notes: 'x'.repeat(5001) },
      { layout: 'content', slots: { title: TABLE } },
    ]) {
      const bad = await s.call('slides_create', { title: 'x', slides: [slide] })
      expect(bad.error).not.toBeNull()
      expect(bad.data).toBeNull()
    }
  })
})

describe('slides_edit: notes and chapters', () => {
  async function seeded(s: Awaited<ReturnType<typeof setup>>) {
    const made = await s.call('slides_edit', {
      id: s.deck,
      base_version: 0,
      ops: [
        { op: 'add_slide', layout: 'title', slots: { title: 'A' }, notes: 'first notes', chapter: 'One' },
        { op: 'add_slide', layout: 'content', slots: { title: 'B', body: '- b' } },
        { op: 'add_slide', layout: 'content', slots: { title: 'C' }, chapter: 'Two' },
      ],
    })
    expect(made.error).toBeNull()
    const ids = made.data.results.map((r: Loose) => r.slide) as [string, string, string]
    return { ids, version: made.data.version as number }
  }

  test('set_notes writes and empties notes; a person typing notes after base_version makes "slot_changed" with slot "notes"', async () => {
    const s = await setup()
    const { ids, version } = await seeded(s)
    const set = await s.call('slides_edit', {
      id: s.deck,
      base_version: version,
      ops: [{ op: 'set_notes', slide: ids[1], markdown: 'Talk about **b**' }],
    })
    expect(set.error).toBeNull()
    let r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[1].notes.markdown).toBe('Talk about **b**')
    // 人がノートを書いた。エージェントは古い版で同じノートを書く: 断られる。
    const p = await s.person({
      base_version: set.data.version,
      ops: [{ op: 'set_notes', slide: ids[1], markdown: 'typed by a person' }],
    })
    expect(p.status).toBe(200)
    const no = await s.call('slides_edit', {
      id: s.deck,
      base_version: set.data.version,
      ops: [{ op: 'set_notes', slide: ids[1], markdown: 'replaced' }],
    })
    expect(no.error).toMatchObject({ error: 'conflict', status: 409 })
    expect(no.error.problems[0]).toMatchObject({ reason: 'slot_changed', slide: ids[1], slot: 'notes' })
    r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[1].notes.markdown).toBe('typed by a person')
    // 同じ古い版でも、別の欄（題）は通る。
    const other = await s.call('slides_edit', {
      id: s.deck,
      base_version: set.data.version,
      ops: [{ op: 'set_slot', slide: ids[1], slot: 'title', markdown: 'B2' }],
    })
    expect(other.error).toBeNull()
    // 空にする。
    const empty = await s.call('slides_edit', {
      id: s.deck,
      base_version: other.data.version,
      ops: [{ op: 'set_notes', slide: ids[1], markdown: '' }],
    })
    expect(empty.error).toBeNull()
    r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[1].notes).toBeUndefined()
  })

  test('set_chapter starts, renames and ends a chapter; an old base_version after a person changed that slide is refused', async () => {
    const s = await setup()
    const { ids, version } = await seeded(s)
    const set = await s.call('slides_edit', {
      id: s.deck,
      base_version: version,
      ops: [
        { op: 'set_chapter', slide: ids[1], title: 'Middle' },
        { op: 'set_chapter', slide: ids[2], title: null },
      ],
    })
    expect(set.error).toBeNull()
    let r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides.map((x: Loose) => x.chapter ?? null)).toEqual(['One', 'Middle', null])
    expect(r.chapters.map((c: Loose) => [c.title, c.count])).toEqual([
      ['One', 1],
      ['Middle', 2],
    ])
    // 人が同じスライドの章名を変えた後、古い版で章を変える: 断られる。
    const p = await s.person({
      base_version: set.data.version,
      ops: [{ op: 'set_chapter', slide: ids[1], title: 'By person' }],
    })
    expect(p.status).toBe(200)
    const no = await s.call('slides_edit', {
      id: s.deck,
      base_version: set.data.version,
      ops: [{ op: 'set_chapter', slide: ids[1], title: 'Agent' }],
    })
    expect(no.error).toMatchObject({ error: 'conflict' })
    expect(no.error.problems[0]).toMatchObject({ reason: 'slide_changed', slide: ids[1] })
    r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[1].chapter).toBe('By person')
  })

  test('the same notes or chapter twice in one request is refused; a bad chapter is refused', async () => {
    const s = await setup()
    const { ids, version } = await seeded(s)
    for (const ops of [
      [
        { op: 'set_notes', slide: ids[0], markdown: 'a' },
        { op: 'set_notes', slide: ids[0], markdown: 'b' },
      ],
      [
        { op: 'set_chapter', slide: ids[0], title: 'a' },
        { op: 'set_chapter', slide: ids[0], title: 'b' },
      ],
      [{ op: 'set_chapter', slide: ids[0], title: 'x'.repeat(81) }],
    ]) {
      const bad = await s.call('slides_edit', { id: s.deck, base_version: version, ops })
      expect(bad.error).not.toBeNull()
    }
    const r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[0].notes.markdown).toBe('first notes')
    expect(r.slides[0].chapter).toBe('One')
  })

  test('deleting the first slide of a chapter moves the chapter on; duplicating copies notes but not the chapter', async () => {
    const s = await setup()
    const { ids, version } = await seeded(s)
    const dup = await s.call('slides_edit', {
      id: s.deck,
      base_version: version,
      ops: [{ op: 'duplicate_slide', slide: ids[0] }],
    })
    expect(dup.error).toBeNull()
    let r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[1].notes.markdown).toBe('first notes')
    expect(r.slides[1].chapter).toBeUndefined()
    const del = await s.call('slides_edit', {
      id: s.deck,
      base_version: dup.data.version,
      ops: [{ op: 'delete_slide', slide: ids[0] }],
    })
    expect(del.error).toBeNull()
    r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[0].chapter).toBe('One')
  })

  test('a numbered title is a title, not a list; a chart that cannot be drawn is written with "chart_unreadable"', async () => {
    const s = await setup()
    const { ids, version } = await seeded(s)
    const ok = await s.call('slides_edit', {
      id: s.deck,
      base_version: version,
      ops: [
        { op: 'set_slot', slide: ids[1], slot: 'title', markdown: '3. 売上の中身' },
        {
          op: 'set_slot',
          slide: ids[1],
          slot: 'body',
          markdown: '```chart\ntype: bar\n| a | b |\n| --- | --- |\n| x | y |\n```',
        },
      ],
    })
    expect(ok.error).toBeNull()
    expect(JSON.stringify(ok.data)).toContain('chart_unreadable')
    const r = (await s.call('slides_read', { id: s.deck })).data
    expect(r.slides[1].slots[0].markdown).toBe('3\\. 売上の中身')
    // 読んだまま書き戻しても変わらない。
    const again = await s.call('slides_edit', {
      id: s.deck,
      base_version: r.version,
      ops: [{ op: 'set_slot', slide: ids[1], slot: 'title', markdown: r.slides[1].slots[0].markdown }],
    })
    expect(again.error).toBeNull()
    expect((await s.call('slides_read', { id: s.deck })).data.slides[1].slots[0].markdown).toBe('3\\. 売上の中身')
  })

  // M3 から本番の手引きは HTML を先に教える。ノートと章はどちらにもある。型の欄の表とグラフ（```chart）は、門が閉じた時の手引き。
  test('get_guide explains notes and chapters; with the HTML gate closed also layout tables and charts', async () => {
    const s = await setup()
    const open = JSON.stringify((await s.call('get_guide', { kind: 'slides' })).data)
    for (const words of ['set_notes', 'set_chapter', 'Speaker notes', 'Chapters']) {
      expect(open).toContain(words)
    }
    shutHtmlGate()
    try {
      const text = JSON.stringify((await s.call('get_guide', { kind: 'slides' })).data)
      for (const words of ['set_notes', 'set_chapter', 'chart_unreadable', '```chart', 'Speaker notes', 'Chapters']) {
        expect(text).toContain(words)
      }
      expect(text).not.toContain('tables are refused')
    } finally {
      closeHtmlGate()
    }
  })
})
