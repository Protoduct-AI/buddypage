// TJ-5: 画面の微調整その2（色・文字の大きさ・順・複製・消す・グラフの数字）が、部屋を通ってソースの1か所に入り、`slides_read` で
// 読める。その後 AI が `replace_html` で言葉を直しても、人の直しが残る（SPEC_slides_ext_v03 の S3）。
// 人の書き方は、画面と同じ共有の関数（@app/shared の planTagEdit・planDuplicate・planRemove）で作った差を、部屋につないだ
// 人の Y.Text に1回の取引で当てる（画面の edit.ts と同じ）。本物の OAuth の層と `/mcp` の入口、本物の部屋。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { planDuplicate, planRemove, planTagEdit, type TagChange, type TextEdit, tagAnchorOf } from '@app/shared'
import { slideHtmlText } from '@app/slides'
import type * as Y from 'yjs'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { closeHtmlGate, HTML_TUNING, openHtmlGate } from '../test/html-gate'
import { makeR2 } from '../test/harness'
import { htmlOpenTools } from '../test/html-tools'
import { makeMcpWorld } from '../test/mcp-kit'

const Room = await loadRoomClass(mock.module)
afterEach(closeHtmlGate)

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

async function setup() {
  const w = await makeMcpWorld(mock.module, { tools: htmlOpenTools() })
  const cast = await seedCast(w.db)
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  await seedShare(w.db, { artifactId: deck, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  openHtmlGate()
  const rooms = makeRoomNamespace(Room, w.db, HTML_TUNING)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({ ROOM: rooms.binding, FILES: r2, RL_WRITE: { limit: async () => ({ success: true }) } })
  const owner = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
  const read = async () => (await w.callTool(owner, 'slides_read', { id: deck })).data as Loose
  const edit = async (ops: Loose[]) =>
    w.callTool(owner, 'slides_edit', { id: deck, base_version: (await read()).version, ops })
  return { w, cast, deck, rooms, read, edit }
}

/** 差を、後ろから1回の取引で当てる（画面の書き戻しと同じ）。 */
function apply(text: Y.Text, edits: readonly TextEdit[]) {
  text.doc?.transact(() => {
    for (const e of [...edits].sort((a, b) => b.from - a.from)) {
      if (e.to > e.from) text.delete(e.from, e.to - e.from)
      if (e.insert) text.insert(e.from, e.insert)
    }
  })
}
function writeTag(text: Y.Text, el: number, change: TagChange) {
  const src = text.toString()
  const anchor = tagAnchorOf(src, el)
  if (!anchor) throw new Error(`no tag ${el}`)
  const plan = planTagEdit(src, anchor, change)
  if (!plan.ok) throw new Error(`refused: ${plan.reason}`)
  apply(text, plan.edits)
}

const SRC = '<div>\n<h2>Sales</h2>\n<p>Up 42%</p>\n<p>Old line</p>\n</div>'
const absCount = (s: string) => s.match(/position\s*:\s*absolute/g)?.length ?? 0

describe('S3: the person’s adjustments land in one place, slides_read reads them, and an AI replace_html keeps them', () => {
  test('color, font size, order, duplicate and remove from the screen; then replace_html changes the words only', async () => {
    const s = await setup()
    const made = await s.edit([{ op: 'add_slide', layout: 'html', html: SRC }])
    expect(made.error).toBeNull()
    const slide = (made.data as Loose).results[0].slide as string

    const h = s.rooms.harness(s.deck)
    const a = await h.connect(s.cast.editor, { kind: 'slides' })
    const text = slideHtmlText(a.doc, slide)
    expect(text.toString()).toBe(SRC)
    // 印: 0 div、1 h2、2 p（Up）、3 p（Old）。
    writeTag(text, 1, { style: { color: 'var(--bp-accent)', 'font-size': '48px' } })
    writeTag(text, 2, { style: { 'background-color': '#ffeeaa', 'z-index': '1', position: 'relative' } })
    const dup = planDuplicate(text.toString(), tagAnchorOf(text.toString(), 2)!, [])
    expect(dup).not.toBeNull()
    apply(text, [dup!])
    const rm = planRemove(text.toString(), tagAnchorOf(text.toString(), 4)!, [])
    expect(rm).not.toBeNull()
    apply(text, [rm!])
    await h.settle()
    expect(a.rejections()).toEqual([])

    const adjusted =
      '<div>\n<h2 style="color: var(--bp-accent); font-size: 48px;">Sales</h2>\n' +
      '<p style="background-color: #ffeeaa; z-index: 1; position: relative;">Up 42%</p>' +
      '<p style="background-color: #ffeeaa; z-index: 1; position: relative;">Up 42%</p>\n\n</div>'
    const r1 = await s.read()
    expect(r1.slides[0].html).toBe(adjusted)
    // 流れの中の要素に、absolute は書かない。
    expect(absCount(r1.slides[0].html)).toBe(0)

    // AI が言葉を直す（人の直しの外の1か所）。人の宣言は全部残る。
    const ai = await s.edit([{ op: 'replace_html', slide, find: 'Sales', replace: 'Revenue' }])
    expect(ai.error).toBeNull()
    await h.settle()
    const r2 = await s.read()
    expect(r2.slides[0].html).toBe(adjusted.replace('Sales', 'Revenue'))
    expect(text.toString()).toBe(adjusted.replace('Sales', 'Revenue'))
    await h.close(a)
  })

  test('the chart numbers typed in the panel are read back; replace_html on the title keeps them and the attributes', async () => {
    const s = await setup()
    const chart = '<h2>Q</h2>\n<bp-chart w="600" h="300" highlight="B">\nbar\nA,1\nB,2\n</bp-chart>'
    const made = await s.edit([{ op: 'add_slide', layout: 'html', html: chart }])
    expect(made.error).toBeNull()
    const slide = (made.data as Loose).results[0].slide as string
    const h = s.rooms.harness(s.deck)
    const a = await h.connect(s.cast.editor, { kind: 'slides' })
    const text = slideHtmlText(a.doc, slide)
    // 画面の「数字を直す」と同じ差: 開きタグと閉じタグの間を丸ごと入れ替える（属性に触らない）。
    const src = text.toString()
    const from = src.indexOf('>', src.indexOf('<bp-chart')) + 1
    apply(text, [{ from, to: src.indexOf('</bp-chart>'), insert: '\nbar\nA,7\nB,9\n' }])
    await h.settle()
    expect(a.rejections()).toEqual([])
    const ai = await s.edit([{ op: 'replace_html', slide, find: '<h2>Q</h2>', replace: '<h2>Q4</h2>' }])
    expect(ai.error).toBeNull()
    expect((await s.read()).slides[0].html).toBe(
      '<h2>Q4</h2>\n<bp-chart w="600" h="300" highlight="B">\nbar\nA,7\nB,9\n</bp-chart>',
    )
    await h.close(a)
  })
})
