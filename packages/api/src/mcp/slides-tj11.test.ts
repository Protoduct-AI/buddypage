// TJ-11: MCP の形（SPEC_slides_ext_v03 7.7）。
// - 版 4（M3〜M4）: 型の4つの形（型の create・add_slide・set_slot・set_layout）は今のまま動き、`layout_deprecated` が付く。
//   承認待ち（approval_required）の答えにも付く。
// - 版 5（M4 の後）: 4つの形は `layout_removed`（422、次の一手の文つき）で断り、知らない引数の断りより先に出す。何も書かない。
//   道具の形（schema）・説明・手引きに型の名前が無い。`layout:"html"` と layout を省いた形は通る。slides_read は HTML だけを返す。
// 版 5 の門（`htmlOnlyGate`）と部屋（`HTML_ONLY_TUNING`）は、テストの中だけで替える（本番の版は 4 のまま）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { LAYOUT_CSS_MARKER, SLIDE_TEMPLATE_NAMES } from '@app/slides'
import { seedArtifact, seedCast, seedLinkShare, seedShare } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { closeHtmlGate, HTML_ONLY_TUNING, HTML_TUNING, htmlOnlyGate, openHtmlGate } from '../test/html-gate'
import { makeR2 } from '../test/harness'
import { htmlOnlyTools, htmlOpenTools } from '../test/html-tools'
import { ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import { LAYOUT_DEPRECATED_LINE } from './tools/get-guide'

const Room = await loadRoomClass(mock.module)

afterEach(closeHtmlGate)

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

const HTML_SLIDE = { html: '<div class="slide"><h2 class="bp-title">Hello</h2></div>', notes: 'n' }

/**
 * `v: 4` は本番の設定（門も部屋も版 4、道具は開いた形）。`v: 5` は門と部屋を版 5 にし、道具は `shape` の形
 * （'only' は版 5 の形、'open' は版 4 の形のまま。版 5 へ替えた直後に、古い形の道具が残っている時）。
 */
async function setup(o: { v: 4 | 5; shape?: 'only' | 'open' }) {
  const w = await makeMcpWorld(mock.module, {
    tools: o.v === 5 && (o.shape ?? 'only') === 'only' ? htmlOnlyTools() : htmlOpenTools(),
  })
  const cast = await seedCast(w.db)
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  await seedShare(w.db, { artifactId: deck, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  openHtmlGate()
  // 写しを渡す（版 5 へ替える時に書き換えるので、共有の定数を汚さない）。
  const rooms = makeRoomNamespace(Room, w.db, { ...HTML_TUNING })
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  })
  const owner = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
  const read = async (id = deck) => (await w.callTool(owner, 'slides_read', { id })).data as Loose
  const edit = async (ops: Loose[], id = deck, extra: Record<string, unknown> = {}) =>
    w.callTool(owner, 'slides_edit', { id, base_version: (await read(id)).version, ops, ...extra })
  const create = (args: Record<string, unknown>) => w.callTool(owner, 'slides_create', args)
  const decks = () =>
    (w.d1.sqlite.query("SELECT COUNT(*) AS n FROM artifacts WHERE kind = 'slides'").get() as { n: number }).n
  /** 版 5 へ替える（本体の門。部屋は、版 4 で置いた型のスライドを持ったまま、次に開いた時に HTML へ移す）。 */
  const toV5 = () => {
    htmlOnlyGate()
    Object.assign(rooms.tuning, HTML_ONLY_TUNING)
  }
  return { w, cast, deck, rooms, owner, read, edit, create, decks, toV5 }
}

const noticesOf = (d: Loose, notice: string) => ((d?.notices ?? []) as Loose[]).filter((n) => n.notice === notice)

/** `layout_removed` の断り（422・何も書いていない・次の一手）。 */
function expectRemoved(r: Loose, fix: 'add' | 'edit') {
  expect(r.isError).toBe(true)
  expect(r.error).toMatchObject({ error: 'layout_removed' })
  expect(r.error.message).toContain('Nothing was written')
  expect(r.error.fix).toContain(fix === 'add' ? '"html"' : 'replace_html')
  expect(Array.isArray(r.error.problems)).toBe(true)
}

describe('version 4 (M3 to M4): layout slides still work and carry layout_deprecated', () => {
  test('the 4 layout forms are written and get the notice', async () => {
    const s = await setup({ v: 4 })
    const made = await s.create({ title: 'Old', slides: [{ layout: 'title', slots: { title: 'A' } }, HTML_SLIDE] })
    expect(made.error).toBeNull()
    expect(noticesOf(made.data, 'layout_deprecated')).toEqual([{ notice: 'layout_deprecated', count: 1 }])
    const id = (made.data as Loose).id as string
    const add = await s.edit([{ op: 'add_slide', layout: 'content', slots: { title: 'C' } }], id)
    expect(noticesOf(add.data, 'layout_deprecated')).toHaveLength(1)
    const slide = (add.data as Loose).results[0].slide as string
    const slot = await s.edit([{ op: 'set_slot', slide, slot: 'title', markdown: 'D' }], id)
    expect(noticesOf(slot.data, 'layout_deprecated')).toHaveLength(1)
    const lay = await s.edit([{ op: 'set_layout', slide, layout: 'title' }], id)
    expect(noticesOf(lay.data, 'layout_deprecated')).toHaveLength(1)
  })

  test('the approval_required answer on a public deck carries layout_deprecated too; an HTML change does not', async () => {
    const s = await setup({ v: 4 })
    const first = await s.edit([{ op: 'add_slide', layout: 'title', slots: { title: 'Plan' } }])
    expect(first.error).toBeNull()
    const slide = (first.data as Loose).results[0].slide as string
    await seedLinkShare(s.w.db, { artifactId: s.deck, createdBy: s.cast.owner })
    s.w.d1.sqlite.query('UPDATE artifacts SET meta_rev = meta_rev + 1 WHERE id = ?').run(s.deck)
    const asked = await s.edit([{ op: 'set_slot', slide, slot: 'title', markdown: 'Plan 2' }])
    expect(asked.error).toBeNull()
    expect(asked.data).toMatchObject({ status: 'approval_required', approvalState: 'pending' })
    expect(noticesOf(asked.data, 'layout_deprecated')).toEqual([{ notice: 'layout_deprecated', count: 1 }])
    expect((asked.data as Loose).notices_note).toContain('will be removed')
    const html = await s.edit([{ op: 'add_slide', ...HTML_SLIDE }])
    expect(html.data).toMatchObject({ status: 'approval_required' })
    expect(noticesOf(html.data, 'layout_deprecated')).toHaveLength(0)
  })

  test('the version 4 descriptions say layout slides will be removed', async () => {
    const s = await setup({ v: 4 })
    const listed = (await s.w.listTools(s.owner)).tools as Loose
    const byName = new Map<string, Loose>(listed.map((t: Loose) => [t.name, t]))
    expect(byName.get('slides_edit').description).toContain('will be removed')
    expect(byName.get('slides_read').description).toContain('will be removed')
  })
})

describe('version 5 (after M4): layout slides are refused with layout_removed', () => {
  for (const shape of ['only', 'open'] as const) {
    test(`the 4 layout forms are refused with 422 layout_removed and nothing is written (${shape} tool shape)`, async () => {
      const t = await setup({ v: 5, shape })
      const target = t.deck
      const first = await t.edit([{ op: 'add_slide', ...HTML_SLIDE }])
      expect(first.error).toBeNull()
      const sid = (first.data as Loose).results[0].slide as string
      t.toV5()
      const before = (await t.read(target)).version
      const decks = t.decks()

      const made = await t.create({ title: 'Old', slides: [{ layout: 'title', slots: { title: 'A' } }] })
      expectRemoved(made, 'add')
      expect(made.error.problems[0]).toMatchObject({ slide_index: 0 })
      expect(t.decks()).toBe(decks)

      expectRemoved(await t.edit([{ op: 'add_slide', layout: 'content', slots: { title: 'C' } }], target), 'add')
      expectRemoved(await t.edit([{ op: 'set_slot', slide: sid, slot: 'title', markdown: 'D' }], target), 'edit')
      expectRemoved(await t.edit([{ op: 'set_layout', slide: sid, layout: 'title' }], target), 'edit')
      // 型の名前が無くても、slots があれば型の形。
      expectRemoved(await t.edit([{ op: 'add_slide', slots: { title: 'x' } }], target), 'add')
      expect((await t.read(target)).version).toBe(before)
      expect(t.decks()).toBe(decks)
    })
  }

  test('layout_removed comes before the unknown argument refusal', async () => {
    const s = await setup({ v: 5 })
    s.toV5()
    const made = await s.create({ title: 'Old', template: 'x', slides: [{ layout: 'title', slots: { title: 'A' } }] })
    expectRemoved(made, 'add')
    const edit = await s.edit([{ op: 'set_layout', slide: 'nope', layout: 'title', extra: 1 }], s.deck, { foo: 1 })
    expectRemoved(edit, 'edit')
  })

  test('layout "html" and a left-out layout pass; the deck has HTML slides', async () => {
    const s = await setup({ v: 5 })
    s.toV5()
    const made = await s.create({ title: 'New', slides: [{ layout: 'html', ...HTML_SLIDE }, HTML_SLIDE] })
    expect(made.error).toBeNull()
    const id = (made.data as Loose).id as string
    const add = await s.edit([{ op: 'add_slide', layout: 'html', ...HTML_SLIDE }], id)
    expect(add.error).toBeNull()
    const back = await s.read(id)
    expect(back.slides).toHaveLength(3)
    for (const sl of back.slides) expect(sl.layout).toBe('html')
  })

  test('the version 5 tool shapes and descriptions name no layouts, slots, set_slot or set_layout', async () => {
    const s = await setup({ v: 5 })
    const listed = (await s.w.listTools(s.owner)).tools as Loose[]
    for (const name of ['slides_create', 'slides_edit', 'slides_read']) {
      const tool = listed.find((t) => t.name === name)
      const text = JSON.stringify(tool)
      for (const word of ['set_slot', 'set_layout', '"slots"', 'hidden_slots', 'layout_deprecated']) {
        expect(text).not.toContain(word)
      }
      // "title" は欄の名前でもあるので、型の名前の列（enum）として見る。
      for (const layout of SLIDE_TEMPLATE_NAMES) {
        if (layout !== 'title') expect(text).not.toContain(`"${layout}"`)
      }
      expect(text).not.toMatch(/"enum":\[[^\]]*"title"/)
    }
  })

  test('slides_read returns HTML slides only, even for a layout slide left from version 4', async () => {
    // 版 4 の形の道具と部屋で型のスライドを置いてから、版 5 へ替える（読む口の動きは門で決まる）。
    const s = await setup({ v: 5, shape: 'open' })
    const first = await s.edit([{ op: 'add_slide', layout: 'title', slots: { title: 'Plan', subtitle: '2027' } }])
    expect(first.error).toBeNull()
    s.toV5()
    const back = await s.read()
    expect(back.slides).toHaveLength(1)
    const sl = back.slides[0]
    expect(sl.layout).toBe('html')
    expect(sl.html).toContain('Plan')
    expect(sl.slots).toBeUndefined()
    expect(sl.hidden_slots).toBeUndefined()
    expect(sl.overflow).toBeUndefined()
    // 部屋が開いたまま（まだ移していない）なので、読んだ HTML は保存していないと添える。
    expect(back.unconverted_note).toContain('not saved')
    // 組んだ枚の見た目に要る型の CSS も、読む答えにだけ足す。
    expect(back.css).toContain(LAYOUT_CSS_MARKER)
  })

  test('get_guide at version 5 has no layout line and no layout names', async () => {
    const s = await setup({ v: 5 })
    s.toV5()
    const g = await s.w.callTool(s.owner, 'get_guide', { kind: 'slides' })
    const text = JSON.stringify(g.data)
    expect(text).not.toContain(LAYOUT_DEPRECATED_LINE)
    expect(text).not.toContain('set_slot')
    // 例の名前（two_column など）は HTML の例なので残る。型の欄（body2・hidden_slots）は無い。
    expect(text).not.toContain('body2')
    expect(text).not.toContain('hidden_slots')
  })
})
