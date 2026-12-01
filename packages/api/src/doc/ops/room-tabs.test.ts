// T2b-9: 文書のタブ（SPEC v08 3章 T2b-9）。本物の部屋に、書く口の操作 add_tab・rename_tab・move_tab・delete_tab を頼み、
// 画面と同じエディターの「人」をつないで確かめる。判定: 2人が同時にタブを足して両方残る。消すのと、そのタブに打つのが
// 同時でも部屋が止まらない。タブ 50 個の上限。前からの文書（タブ1つ）がそのまま。タブを名指しして書ける。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { MAX_TABS, docModel, listTabs, newBlockId, tabBody } from '@app/editor'
import * as Y from 'yjs'
import { and, eq } from 'drizzle-orm'
import { shares, versions } from '../../db/schema'
import { loadRoomClass } from '../../room/testing'
import { type SnapshotBucket, snapshotIo } from '../../room/snapshot'
import { withVersionDoc } from '../read/form'
import { type DocScene, openDocScene } from '../../test/doc-ops'
import { makeR2 } from '../../test/harness'
import { readDocContent } from '../read/tabs'

const Room = await loadRoomClass(mock.module)
const realIo = { ...snapshotIo }
const scenes: DocScene[] = []
let bucket = makeR2()

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const s of scenes.splice(0)) s.destroy()
})

async function open(): Promise<DocScene> {
  const s = await openDocScene(Room)
  scenes.push(s)
  bucket = makeR2()
  snapshotIo.db = () => s.db
  snapshotIo.bucket = () => bucket as unknown as SnapshotBucket
  return s
}

const tabs = (s: DocScene) => listTabs(s.doc)
const titles = (s: DocScene) => tabs(s).map((t) => t.title)
const textOfTab = (s: DocScene, id: string) =>
  docModel
    .blocks(tabBody(s.doc, id))
    .map((b) => docModel.texts(b).map((t) => (t.toDelta() as { insert: unknown }[]).map((d) => d.insert).join('')))
    .join('|')

async function addTab(s: DocScene, title: string, extra: Record<string, unknown> = {}) {
  return s.edit({ base_version: await s.rev(), ops: [{ op: 'add_tab', title, ...extra }] })
}

describe('タブの操作', () => {
  test('足す（中身つき・位置つき）・名前を変える・動かす・消す。答えに、タブの ID', async () => {
    const s = await open()
    await s.fill('本文')
    const first = s.tabId()
    const a = await addTab(s, '  付録\nA  ', { markdown: '# 付録の題\n\n付録の本文' })
    expect(a.status).toBe(200)
    const aId = a.body.results[0].tab as string
    expect(a.body.results[0].created).toHaveLength(2)
    expect(titles(s)).toEqual(['', '付録 A'])
    expect(textOfTab(s, aId)).toBe('付録の題|付録の本文')
    // 先頭に足す。中身が無ければ、空の段落1つ（2人が同時に開いても、段落が2つにならない）。
    const b = await addTab(s, '表紙', { after: null })
    const bId = b.body.results[0].tab as string
    expect(tabs(s).map((t) => t.id)).toEqual([bId, first, aId])
    expect(docModel.blocks(tabBody(s.doc, bId))).toHaveLength(1)
    // 名前を変える・動かす。
    const r = await s.edit({
      base_version: await s.rev(),
      ops: [
        { op: 'rename_tab', tab: first, title: '本文' },
        { op: 'move_tab', tab: bId, after: aId },
      ],
    })
    expect(r.status).toBe(200)
    expect(titles(s)).toEqual(['本文', '付録 A', '表紙'])
    // 消す: 一覧から外れ、本文は空になる。
    const d = await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_tab', tab: aId }] })
    expect(d.status).toBe(200)
    expect(d.body.results[0].deleted).toHaveLength(2)
    expect(titles(s)).toEqual(['本文', '表紙'])
    expect(tabBody(s.doc, aId).length).toBe(0)
    expect(s.rejections()).toEqual([])
  })

  test('タブを名指しして書ける。無いタブは tab_not_found', async () => {
    const s = await open()
    await s.fill('一つめのタブ')
    const id = (await addTab(s, '二つめ')).body.results[0].tab as string
    const res = await s.edit({
      base_version: await s.rev(),
      tab: id,
      ops: [{ op: 'insert_after', after: null, markdown: '二つめの本文' }],
    })
    expect(res.status).toBe(200)
    expect(res.body.tab).toBe(id)
    expect(textOfTab(s, id)).toBe('二つめの本文|')
    expect(s.text()).toBe('一つめのタブ')
    const ng = await s.edit({
      base_version: await s.rev(),
      tab: 'nope',
      ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
    })
    expect(ng.status).toBe(422)
    expect(ng.body.problems[0].reason).toBe('tab_not_found')
    const ng2 = await s.edit({ base_version: await s.rev(), ops: [{ op: 'rename_tab', tab: 'nope', title: 'x' }] })
    expect(ng2.body.problems[0].reason).toBe('tab_not_found')
  })

  test('形の誤り: 空の名前、最後の1つを消す、書く先のタブを同じ依頼で消す', async () => {
    const s = await open()
    await s.fill('本文')
    const first = s.tabId()
    const empty = await addTab(s, ' \n\t ')
    expect(empty.status).toBe(422)
    expect(empty.body.problems[0].reason).toBe('bad_request')
    const last = await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_tab', tab: first }] })
    expect(last.status).toBe(422)
    expect(last.body.problems[0].reason).toBe('last_tab')
    const other = (await addTab(s, '二つめ')).body.results[0].tab as string
    const both = await s.edit({
      base_version: await s.rev(),
      tab: other,
      ops: [
        { op: 'delete_tab', tab: other },
        { op: 'insert_after', after: null, markdown: 'x' },
      ],
    })
    expect(both.status).toBe(422)
    expect(titles(s)).toHaveLength(2)
  })

  test(`上限 ${MAX_TABS} 個: 越える足し方は、何も書かずに断る`, async () => {
    const s = await open()
    await s.fill('本文')
    const ops = Array.from({ length: MAX_TABS - 2 }, (_, i) => ({ op: 'add_tab', title: `タブ ${i + 2}` }))
    expect((await s.edit({ base_version: await s.rev(), ops })).status).toBe(200)
    expect(tabs(s)).toHaveLength(MAX_TABS - 1)
    const two = await s.edit({
      base_version: await s.rev(),
      ops: [
        { op: 'add_tab', title: 'a' },
        { op: 'add_tab', title: 'b' },
      ],
    })
    expect(two.status).toBe(422)
    expect(two.body.problems.map((p: { reason: string }) => p.reason)).toEqual(['too_many_tabs'])
    expect(tabs(s)).toHaveLength(MAX_TABS - 1)
    expect((await addTab(s, 'ちょうど')).status).toBe(200)
    expect((await addTab(s, '越える')).body.problems[0].reason).toBe('too_many_tabs')
    // 1つ消せば、また足せる（消して足すのを1つの依頼でも）。
    const swap = await s.edit({
      base_version: await s.rev(),
      ops: [
        { op: 'delete_tab', tab: tabs(s)[1]?.id },
        { op: 'add_tab', title: '入れ替え' },
      ],
    })
    expect(swap.status).toBe(200)
    expect(tabs(s)).toHaveLength(MAX_TABS)
  })

  test('2人が同時にタブを足して、両方残る', async () => {
    const s = await open()
    await s.fill('本文')
    const base = await s.rev()
    const [a, b] = await Promise.all([
      s.edit({ base_version: base, ops: [{ op: 'add_tab', title: '一人め' }] }),
      s.edit({ base_version: base, ops: [{ op: 'add_tab', title: '二人め' }] }, s.ids.owner),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(titles(s).sort()).toEqual(['', '一人め', '二人め'].sort())
    // つないでいる人の手元にも、両方とも届く。
    const p = await s.join()
    expect(
      listTabs(p.link.doc)
        .map((t) => t.title)
        .sort(),
    ).toEqual(['', '一人め', '二人め'].sort())
  })

  test('消すのと、そのタブに打つのが同時でも、部屋は止まらない（打った人は断られない）', async () => {
    const s = await open()
    await s.fill('本文')
    const id = (await addTab(s, '消すタブ', { markdown: '消すタブの文' })).body.results[0].tab as string
    const p = await s.join(s.ids.editor, '人', id)
    const watcher = await s.join(s.ids.owner, '見る人')
    // 人の打鍵は、まだ部屋に届いていない（手元にためる）。その間に消す。
    p.link.capture()
    expect(p.human.typeAfter('消すタブの文', '、打った')).toBe(true)
    // 改行で新しい段落を作るのと同じ（本文の直下に、新しいブロック）。
    p.link.doc.transact(() => {
      const para = new Y.XmlElement('paragraph')
      para.setAttribute('id', newBlockId())
      para.insert(0, [new Y.XmlText('次の段落')])
      tabBody(p.link.doc, id).push([para])
    })
    const del = await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_tab', tab: id }] }, s.ids.owner)
    expect(del.status).toBe(200)
    await p.link.flush()
    expect(s.rejections()).toEqual([])
    expect(listTabs(s.doc).map((t) => t.id)).not.toContain(id)
    // 部屋は動き続ける: 残ったタブに、人もエージェントも書ける。
    expect(watcher.human.typeAfter('本文', '！')).toBe(true)
    await s.settle()
    expect(s.text()).toBe('本文！')
    const after = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'insert_after', after: null, markdown: '先頭' }],
    })
    expect(after.status).toBe(200)
    expect(s.rejections()).toEqual([])
  })

  test('人の画面は、タブの一覧を直接は変えられない（今までどおり）。今も無いタブ・一度も無かったタブには書けない', async () => {
    const s = await open()
    await s.fill('本文')
    const p = await s.join()
    p.link.doc.transact(() => {
      const arr = p.link.doc.getArray('tabs')
      arr.delete(0, 1)
    })
    await s.settle()
    expect(s.rejections().join()).toContain('doc.tabs-room-only')
  })

  test('消す前に、まだ版になっていない変更を版にする（消したタブの中身は、その版にある）', async () => {
    const s = await open()
    await s.fill('本文')
    const id = (await addTab(s, '付録', { markdown: '付録の文' })).body.results[0].tab as string
    const count = async () => (await s.db.select().from(versions).where(eq(versions.artifactId, s.ids.doc))).length
    const before = await count()
    const del = await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_tab', tab: id }] })
    expect(del.status).toBe(200)
    expect(await count()).toBe(before + 1)
    const rows = await s.db.select().from(versions).where(eq(versions.artifactId, s.ids.doc))
    const last = rows.sort((x, y) => y.versionNo - x.versionNo)[0]
    const object = await bucket.get(last?.storageKey as string)
    const bytes = new Uint8Array(await (object as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer())
    const saved = withVersionDoc(bytes, (doc) => readDocContent(doc).tabs)
    expect(saved.map((t) => t.title)).toEqual(['', '付録'])
    // 変わっていなければ、もう1つは写さない。
    const id2 = (await addTab(s, '二つめ')).body.results[0].tab as string
    await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_tab', tab: id2 }] })
    expect(await count()).toBe(before + 2)
  })

  test('版を写す間に共有を外されたら、消さない（写した後に、頼んだ人の権限を D1 から聞き直す）', async () => {
    const s = await open()
    await s.fill('本文')
    const id = (await addTab(s, '付録', { markdown: '付録の文' })).body.results[0].tab as string
    const real = bucket
    let revoked = false
    snapshotIo.bucket = () =>
      ({
        ...real,
        get: real.get.bind(real),
        put: async (...args: unknown[]) => {
          if (!revoked) {
            revoked = true
            await s.db.delete(shares).where(and(eq(shares.artifactId, s.ids.doc), eq(shares.subjectId, s.ids.editor)))
          }
          return (real.put as (...a: unknown[]) => unknown)(...args)
        },
      }) as unknown as SnapshotBucket
    const del = await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_tab', tab: id }] })
    expect(revoked).toBe(true)
    expect(del.status).toBe(404)
    expect(listTabs(s.doc).map((t) => t.id)).toContain(id)
    expect(textOfTab(s, id)).toBe('付録の文')
  })
})
