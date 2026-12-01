// T2a-3: エージェントの書き込みを、部屋が当てる（SPEC v05 3章 T2a-3 の行、v04 6.1・8.2・10.3）。
// 本物の部屋（room.ts）を偽の実行環境に載せ、画面と同じエディターの「人」をつないで確かめる。
// 行き先の形は、部屋の数字（tuning）でエディターの形にする（本体の既定は T2a-5 まで段1の形）。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { assignIds, docModel, parseMarkdown, tabBody } from '@app/editor'
import { DOC_RULES } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { versions } from '../../db/schema'
import { shares } from '../../db/schema'
import { loadRoomClass } from '../../room/testing'
import { SNAPSHOT_IDLE_MS, type SnapshotBucket, snapshotIo } from '../../room/snapshot'
import { type DocScene, openDocScene } from '../../test/doc-ops'
import { makeR2 } from '../../test/harness'

const Room = await loadRoomClass(mock.module)
const realIo = { ...snapshotIo }
const scenes: DocScene[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const s of scenes.splice(0)) s.destroy()
})

async function open(o: Parameters<typeof openDocScene>[1] = {}): Promise<DocScene> {
  const s = await openDocScene(Room, o)
  scenes.push(s)
  snapshotIo.db = () => s.db
  snapshotIo.bucket = () => makeR2() as unknown as SnapshotBucket
  return s
}

const MD = '# 題\n\n一つめの段落\n\n二つめの段落\n\n三つめの段落\n'
const idOf = (s: DocScene, text: string) => s.blocks().find((b) => b.text === text)?.id as string

describe('照合（v04 6.1）: 名指ししたブロックごと。全部成功か全部失敗', () => {
  test('ほかのブロックだけが変わっているときは通る。同じブロックが変わっていたら全体を断り、理由を全部返し、何も書かない', async () => {
    const s = await open()
    await s.fill(MD)
    const base = await s.rev()
    const p = await s.join()
    p.human.typeAfter('一つめ', '人')
    await s.settle()
    // 別のブロック（二つめ）への直しは、古い番号のままでも通る。
    const ok = await s.edit({
      base_version: base,
      ops: [{ op: 'replace_text', id: idOf(s, '二つめの段落'), find: '二つめ', replace: '2つめ' }],
    })
    expect(ok.status).toBe(200)
    expect(ok.body.version).toBe(await s.rev())
    // 人が変えたブロック（一つめ）と、エージェントが変えたブロック（2つめ）を、古い番号で直そうとする: 断る。
    const before = await s.rev()
    const text = s.text()
    const ng = await s.edit({
      base_version: base,
      ops: [
        { op: 'replace_block', id: idOf(s, '一つめ人の段落'), markdown: 'x' },
        { op: 'delete_block', id: idOf(s, '2つめの段落') },
        { op: 'replace_text', id: idOf(s, '三つめの段落'), find: '三つめ', replace: '3つめ' },
      ],
    })
    expect(ng.status).toBe(409)
    expect(ng.body.error).toBe('conflict')
    expect(ng.body.problems.map((x: { op: number; reason: string }) => [x.op, x.reason])).toEqual([
      [0, 'block_changed'],
      [1, 'block_changed'],
    ])
    expect(await s.rev()).toBe(before)
    expect(s.text()).toBe(text)
  })

  test('足す操作（後ろに挿入）の場所のブロックと、動かす操作は、照合しない', async () => {
    const s = await open()
    s.harness.control.now = Date.now()
    await s.fill(MD)
    const base = await s.rev()
    const p = await s.join()
    p.human.typeAfter('一つめ', '人')
    await s.settle()
    // 動かすのは入れ直しなので、人が触っている間（3秒）は断る。過ぎてから。
    s.harness.control.now += 3_100
    const res = await s.edit({
      base_version: base,
      ops: [
        { op: 'insert_after', after: idOf(s, '一つめ人の段落'), markdown: '足した段落' },
        { op: 'move_block', id: idOf(s, '一つめ人の段落'), after: idOf(s, '三つめの段落') },
      ],
    })
    expect(res.status).toBe(200)
    expect(s.blocks().map((b) => b.text)).toEqual([
      '題',
      '足した段落',
      '二つめの段落',
      '三つめの段落',
      '一つめ人の段落',
    ])
  })

  test('途中の操作が当てはまらなければ、前の操作も書かない（422）', async () => {
    const s = await open()
    await s.fill(MD)
    const before = await s.rev()
    const text = s.text()
    const res = await s.edit({
      base_version: before,
      ops: [
        { op: 'replace_text', id: idOf(s, '一つめの段落'), find: '一つめ', replace: '1つめ' },
        { op: 'replace_text', id: idOf(s, '二つめの段落'), find: '無い文字', replace: 'x' },
      ],
    })
    expect(res.status).toBe(422)
    expect(res.body.problems[0]).toMatchObject({ op: 1, reason: 'find_not_found' })
    expect(await s.rev()).toBe(before)
    expect(s.text()).toBe(text)
  })

  test('元にした番号が今より先なら断る。上限（操作200個、20万文字）を越える依頼は 413', async () => {
    const s = await open()
    await s.fill(MD)
    const id = idOf(s, '一つめの段落')
    const future = await s.edit({ base_version: (await s.rev()) + 5, ops: [{ op: 'delete_block', id }] })
    expect(future.body.problems[0].reason).toBe('base_version_in_future')
    const many = await s.edit({
      base_version: await s.rev(),
      ops: Array.from({ length: 201 }, () => ({ op: 'delete_block', id })),
    })
    expect(many.status).toBe(422)
    const big = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'insert_after', after: id, markdown: 'あ'.repeat(200_001) }],
    })
    expect(big.status).toBe(413)
  })
})

describe('権限と形', () => {
  test('権限を聞いた後、読み込みと聞き直しを待つ間に取り消しの知らせが来たら、書かない（実行のときに確かめ直す）', async () => {
    const s = await open()
    const t0 = Date.now()
    s.harness.control.now = t0
    await s.fill(MD)
    await s.join(s.ids.owner)
    // つながっている人の確かめを古くして、書く前の聞き直し（#ensureFresh）を待たせる。
    s.harness.control.now = t0 + 60_000
    const room = s.harness.room as unknown as { queryAccess: (ids: readonly string[]) => Promise<Map<string, unknown>> }
    const original = room.queryAccess.bind(room)
    let calls = 0
    room.queryAccess = async (ids) => {
      calls++
      const answer = await original(ids)
      if (calls === 2) {
        // 頼んだ人の権限を聞いた後（1回目）、接続の聞き直し（2回目）の最中に、共有が取り消される。
        await s.db.delete(shares).where(and(eq(shares.artifactId, s.ids.doc), eq(shares.subjectId, s.ids.editor)))
        void s.harness.notify({ kind: 'access-changed' })
        await new Promise((r) => setTimeout(r, 0))
      }
      return answer
    }
    const before = await s.rev()
    const text = s.text()
    const res = await s.edit({
      base_version: before,
      ops: [{ op: 'replace_text', id: idOf(s, '一つめの段落'), find: '一つめ', replace: '1つめ' }],
    })
    expect(res.status).toBe(404)
    expect(calls).toBeGreaterThanOrEqual(3)
    expect(await s.rev()).toBe(before)
    expect(s.text()).toBe(text)
  })

  test('閲覧の人は書けない（403）。権限の無い人には文書の有無を出さない（404）', async () => {
    const s = await open()
    await s.fill(MD)
    const body = { base_version: await s.rev(), ops: [{ op: 'delete_block', id: idOf(s, '一つめの段落') }] }
    expect((await s.edit(body, s.ids.viewer)).status).toBe(403)
    expect((await s.edit(body, s.ids.commenter)).status).toBe(403)
    expect((await s.edit(body, 'nobody')).status).toBe(404)
    expect(s.blocks()).toHaveLength(4)
  })

  test('段1の素の文字の文書は、まだ新しい形ではないと断る（409 not_editor_form）', async () => {
    const s = await open({ tuning: { docRulesTarget: DOC_RULES.plainText } })
    const res = await s.edit({ base_version: 0, ops: [{ op: 'delete_block', id: 'abcdefghij' }] })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('not_editor_form')
  })

  test('危ないリンクは、部屋に入る前に断る', async () => {
    const s = await open()
    await s.fill(MD)
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'insert_after', after: null, markdown: '[x](javascript:alert(1))' }],
    })
    expect([422]).toContain(res.status)
    expect(s.text()).not.toContain('x|題')
  })
})

describe('配る相手', () => {
  test('しばらく何も送っていない画面（確かめが30秒より古い）にも、エージェントの書き込みが届く', async () => {
    const s = await open()
    const t0 = Date.now()
    s.harness.control.now = t0
    await s.fill(MD)
    const p = await s.join()
    s.harness.control.now = t0 + 60_000
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_text', id: idOf(s, '一つめの段落'), find: '一つめ', replace: '1つめ' }],
    })
    expect(res.status).toBe(200)
    expect(p.human.allText()).toContain('1つめの段落')
  })
})

describe('block_busy（人が触っているブロックへの入れ直し）', () => {
  test('人のカーソルが少し前に動いたブロックの種類は変えられない。文字だけの直しは通る。時間が過ぎれば通る', async () => {
    const s = await open()
    await s.fill(MD)
    const p = await s.join()
    const id = idOf(s, '二つめの段落')
    s.harness.control.now = Date.now()
    p.human.placeCursor(id, 2)
    await s.settle()
    const busy = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id, markdown: '## 二つめの段落' }],
    })
    expect(busy.status).toBe(409)
    expect(busy.body.error).toBe('busy')
    expect(busy.body.problems[0]).toMatchObject({ reason: 'block_busy', block: id, attempts: 1 })
    const text = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_text', id, find: '二つめ', replace: '2つめ' }],
    })
    expect(text.status).toBe(200)
    // 3回続けて断られると、入れ直しにならない直し方を勧める。
    for (let i = 0; i < 2; i++) {
      p.human.placeCursor(id, 1 + i)
      await s.settle()
      await s.edit({ base_version: await s.rev(), ops: [{ op: 'replace_block', id, markdown: '> 2つめの段落' }] })
    }
    p.human.placeCursor(id, 3)
    await s.settle()
    const third = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id, markdown: '> 2つめの段落' }],
    })
    expect(third.body.problems[0].suggestion).toBeString()
    s.harness.control.now = (s.harness.control.now as number) + 3_100
    const later = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id, markdown: '> 2つめの段落' }],
    })
    expect(later.status).toBe(200)
    expect(s.blocks().find((b) => b.id === id)?.type).toBe('blockquote')
  })
})

describe('改訂番号を進めない（v05 T2a-3 の行。T2a-2 の報告 7章 11）', () => {
  test('すでに当たっている更新の送り直しでは、改訂番号も、ブロックごとの番号も、保存の行も増えない', async () => {
    const s = await open()
    await s.fill(MD)
    const p = await s.join()
    p.human.typeAfter('一つめ', 'あいう')
    await s.settle()
    const look = async () => {
      const l = await s.harness.room.look()
      return {
        rev: l.store.rev,
        rows: l.store.rows,
        blocks: s.harness.state.storage.sql.exec('SELECT block_id, rev FROM block_ver ORDER BY block_id').toArray(),
      }
    }
    const before = await look()
    const client = p.link.client
    // 全部の中身（部屋がもう持っている物）を、ふつうの更新と、つなぎ直しの返事の形で送り直す。
    client.sendUpdate(Y.encodeStateAsUpdate(client.doc))
    client.sendAsSyncStep2(Y.encodeStateAsUpdate(client.doc))
    await s.settle()
    expect(await look()).toEqual(before)
    expect(s.rejections()).toEqual([])
  })

  test('休眠から起きて、開いたままの画面が消した文字の記録を送り直しても、番号は進まず、同じ中身の自動の版はできない', async () => {
    const s = await open()
    const t0 = 1_800_000_000_000
    s.harness.control.now = t0
    await s.fill(MD)
    const p = await s.join()
    // 文字を消したことがある文書（消した印がある）。
    p.human.typeAfter('一つめ', 'けす')
    await s.settle()
    const root = tabBody(p.link.client.doc, s.tabId())
    const para = docModel.blocks(root).find((b) => docModel.toNode(b).content?.[0]?.text?.includes('けす'))
    const text = para ? docModel.textOf(para, false) : null
    text?.delete(3, 2)
    await s.settle()
    // 5分たって、自動の版ができる。
    s.harness.control.now = t0 + SNAPSHOT_IDLE_MS + 1_000
    await s.harness.alarm()
    const count = async () => (await s.db.select().from(versions).where(eq(versions.artifactId, s.ids.doc))).length
    const versionsBefore = await count()
    expect(versionsBefore).toBeGreaterThan(0)
    const rev = await s.rev()
    const rows = (await s.harness.room.look()).store.rows
    // 休眠から起きる。開いたままの画面は、つなぎ直しの返事（消した印の全部）を送り直す。
    s.harness.wake()
    const client = p.link.client
    // 部屋の持っている分との差は、項目なし・消した印の全部（T2a-2 の報告 7章 11 で見つけた送り直しと同じ形）。
    const resend = Y.encodeStateAsUpdate(client.doc, Y.encodeStateVector(client.doc))
    expect(
      (Y.decodeUpdate(resend) as unknown as { ds: { clients: Map<number, unknown> } }).ds.clients.size,
    ).toBeGreaterThan(0)
    client.sendAsSyncStep2(resend)
    client.sendAsSyncStep2(resend)
    await s.settle()
    expect(await s.rev()).toBe(rev)
    expect((await s.harness.room.look()).store.rows).toBe(rows)
    s.harness.control.now = t0 + 2 * SNAPSHOT_IDLE_MS + 2_000
    await s.harness.alarm()
    expect(await count()).toBe(versionsBefore)
  })

  test('先の編集を待つだけの更新（当てても文書が変わらない）は、保存するが番号は進めない。先の編集が届いたら1つ進む', async () => {
    const s = await open()
    await s.fill(MD)
    const a = await s.join()
    const doc = a.link.client.doc
    // 切れている間の画面で、2つの更新を作る（2つめは1つめに頼る）。
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(doc))
    const para = () => docModel.blocks(tabBody(offline, s.tabId()))[1] as Y.XmlElement
    let sv = Y.encodeStateVector(offline)
    ;(docModel.textOf(para(), false) as Y.XmlText).insert(0, 'A')
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    ;(docModel.textOf(para(), false) as Y.XmlText).insert(1, 'B')
    const second = Y.encodeStateAsUpdate(offline, sv)
    const rev = await s.rev()
    a.link.client.sendUpdate(second)
    await s.settle()
    expect(await s.rev()).toBe(rev)
    a.link.client.sendUpdate(first)
    await s.settle()
    expect(await s.rev()).toBe(rev + 1)
    expect(s.blocks()[1]?.text).toBe('AB一つめの段落')
  })
})

describe('文字を救う仕組み（条件 a）', () => {
  test('2万文字の段落の入れ直しで、対応表に書く行は数行（1文字1行ではない）', async () => {
    const s = await open()
    const long = 'あいうえおかきくけこ'.repeat(2_000)
    await s.fill(`# 題\n\n${long}\n`)
    const id = idOf(s, long)
    const before = (await s.harness.room.look()).docOps?.rescueRowsWritten ?? 0
    const res = await s.edit({ base_version: await s.rev(), ops: [{ op: 'replace_block', id, markdown: `> ${long}` }] })
    expect(res.status).toBe(200)
    const after = await s.harness.room.look()
    expect(after.docOps?.rescueRowsWritten).toBeLessThanOrEqual(before + 4)
    expect(after.docOps?.rescueRows?.rescue_char).toBeLessThanOrEqual(3)
  })

  test('人が1文字ずつ打った長い段落（2,000回の更新）を入れ直しても、行は数行', async () => {
    const s = await open()
    await s.fill('# 題\n\nはじめ\n')
    const p = await s.join()
    s.harness.control.now = Date.now()
    for (let i = 0; i < 2_000; i++) p.human.typeAfter(i === 0 ? 'はじめ' : 'はじめ'.concat('字'.repeat(i)), '字')
    await s.settle()
    s.harness.control.now += 3_100
    const id = s.blocks()[1]?.id as string
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id, markdown: `## はじめ${'字'.repeat(2_000)}` }],
    })
    expect(res.status).toBe(200)
    const after = await s.harness.room.look()
    expect(after.docOps?.rescueRows?.rescue_char).toBeLessThanOrEqual(3)
  })

  test('入れ直し → 部屋の立て直し → 行き違いの文字が届く: 対応表は部屋の SQLite にあるので救える（切ると消えて、記録に残る）', async () => {
    for (const rescue of [true, false]) {
      const s = await open({ tuning: rescue ? {} : { rescueTtlMs: 0 } })
      await s.fill(MD)
      const p = await s.join()
      const id = idOf(s, '二つめの段落')
      p.link.hold()
      p.link.capture()
      const res = await s.edit({
        base_version: await s.rev(),
        ops: [{ op: 'replace_block', id, markdown: '> 二つめの段落' }],
      })
      expect(res.body.results[0].recreated).toEqual([id])
      p.human.typeAfter('二つめ', 'ＡＢＣ')
      await s.settle()
      s.harness.wake() // 部屋を落として、保存から作り直す
      await p.link.flush()
      await p.link.release()
      const events = await s.events()
      if (rescue) {
        expect(s.blocks().find((b) => b.id === id)).toMatchObject({ type: 'blockquote', text: '二つめＡＢＣの段落' })
        expect(p.human.allText()).toContain('二つめＡＢＣの段落')
        expect(
          events
            .filter((e) => e.type === 'text.rescued')
            .map((e) => e.payload.text)
            .join(''),
        ).toBe('ＡＢＣ')
      } else {
        expect(s.text()).not.toContain('ＡＢＣ')
        expect(
          events
            .filter((e) => e.type === 'text.lost')
            .map((e) => e.payload.text)
            .join(''),
        ).toBe('ＡＢＣ')
      }
      expect(s.rejections()).toEqual([])
    }
  })

  test('期限（60秒）を過ぎて届いた文字は救わず、消えた文字として記録する。期限の切れた行は消える', async () => {
    const s = await open({ tuning: { rescueTtlMs: 200 } })
    const t0 = Date.now()
    s.harness.control.now = t0
    await s.fill(MD)
    const p = await s.join()
    const id = idOf(s, '二つめの段落')
    p.link.hold()
    await s.edit({ base_version: await s.rev(), ops: [{ op: 'replace_block', id, markdown: '## 二つめの段落' }] })
    expect((await s.harness.room.look()).docOps?.rescueRows?.rescue_char).toBeGreaterThan(0)
    s.harness.control.now = t0 + 1_000
    p.human.typeAfter('二つめ', 'Ｘ')
    await s.settle()
    await p.link.release()
    const events = await s.events()
    expect(
      events
        .filter((e) => e.type === 'text.lost')
        .map((e) => e.payload.text)
        .join(''),
    ).toBe('Ｘ')
    expect((await s.harness.room.look()).docOps?.rescueRows?.rescue_char).toBe(0)
  })
})

describe('ID の直し（ids.repaired）', () => {
  test('人の更新で同じ ID が2つになったら、部屋が後から来た方に新しい ID を付け、出来事に残す', async () => {
    const s = await open()
    await s.fill(MD)
    const p = await s.join()
    const id = idOf(s, '一つめの段落')
    const root = tabBody(p.link.client.doc, s.tabId())
    // 同じ ID の段落を、画面を通さずに足す（行儀の悪い画面のまね）。
    docModel.insert(root, 3, [{ ...assignIds(parseMarkdown('写した段落'))[0], attrs: { id } } as never])
    await s.settle()
    const ids = s.blocks().map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(s.blocks().find((b) => b.text === '一つめの段落')?.id).toBe(id)
    expect((await s.events()).some((e) => e.type === 'ids.repaired')).toBe(true)
    // 直した後は、エージェントがその ID を指せる。
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_text', id, find: '一つめ', replace: '1つめ' }],
    })
    expect(res.status).toBe(200)
  })
})

describe('流す書き込み（stream）', () => {
  test('少しずつ配っても、保存と番号は1回。最後に全部が届く。エージェントのカーソルは終わったら消える', async () => {
    const s = await open()
    await s.fill(MD)
    const p = await s.join()
    const before = await s.rev()
    const text = '流した長い段落です。'.repeat(20)
    const res = await s.edit({
      base_version: before,
      stream: true,
      agent: { name: 'Writer' },
      ops: [{ op: 'insert_after', after: idOf(s, '一つめの段落'), markdown: text }],
    })
    expect(res.status).toBe(200)
    expect(res.body.streamed).toBeGreaterThan(1)
    expect(res.body.stream_stopped).toBeUndefined()
    expect(await s.rev()).toBe(before + 1)
    expect(p.human.allText()).toContain(text)
    expect(
      [...p.link.client.awareness.getStates().values()].some(
        (v) => (v as { user?: { kind?: string } }).user?.kind === 'agent',
      ),
    ).toBe(false)
  })

  test('流している途中で、頼んだ人の権限が取り消されたら、流すのをやめる（中身は、もう保存済みのものを1通で配る）', async () => {
    const s = await open()
    await s.fill(MD)
    const p = await s.join(s.ids.owner)
    const room = s.harness.room as unknown as { pause: (ms: number) => Promise<void> }
    let n = 0
    room.pause = async () => {
      if (n++ !== 1) return
      await s.db.delete(shares).where(and(eq(shares.artifactId, s.ids.doc), eq(shares.subjectId, s.ids.editor)))
      await s.harness.notify({ kind: 'access-changed' })
    }
    const text = '途中で止まる段落です。'.repeat(20)
    const res = await s.edit({
      base_version: await s.rev(),
      stream: true,
      ops: [{ op: 'insert_after', after: null, markdown: text }],
    })
    expect(res.status).toBe(200)
    expect(res.body.stream_stopped).toBe('access-changed')
    expect(n).toBe(2)
    expect(p.human.allText()).toContain(text)
    // 取り消された後は、もう書けない。
    const again = await s.edit({ base_version: await s.rev(), ops: [{ op: 'delete_block', id: s.blocks()[0]?.id }] })
    expect(again.status).toBe(404)
  })
})

describe('解けない保留の片づけ（T2a-2 からの持ち越し）', () => {
  test('保留を作った人が切れて時間が過ぎたら、部屋の上限に当たったときに片づける。待たされた項目は、後で届いても見えない', async () => {
    const s = await open({ tuning: { maxHoldsPerRoom: 2, maxHoldsPerUser: 2, holdStaleMs: 60_000 } })
    const t0 = 1_800_000_000_000
    s.harness.control.now = t0
    await s.fill(MD)
    const makeHeld = (doc: Y.Doc, text: string) => {
      const offline = new Y.Doc()
      Y.applyUpdate(offline, Y.encodeStateAsUpdate(doc))
      let sv = Y.encodeStateVector(offline)
      docModel.insert(tabBody(offline, s.tabId()), 1, assignIds(parseMarkdown(text)))
      const first = Y.encodeStateAsUpdate(offline, sv)
      sv = Y.encodeStateVector(offline)
      const para = docModel.blocks(tabBody(offline, s.tabId()))[1] as Y.XmlElement
      ;(docModel.textOf(para, false) as Y.XmlText).insert(0, '保留')
      return { first, second: Y.encodeStateAsUpdate(offline, sv) }
    }
    const a = await s.join(s.ids.editor)
    const x = makeHeld(a.link.client.doc, '一')
    const y = makeHeld(a.link.client.doc, '二')
    a.link.client.sendUpdate(x.second)
    a.link.client.sendUpdate(y.second)
    await s.settle()
    expect((await s.harness.room.look()).holds).toHaveLength(2)
    await a.link.disconnect()
    // 別の人の、確かめられない更新（正しい切れていた間の編集）。上限に当たるが、古い保留を片づけて入る。
    s.harness.control.now = t0 + 61_000
    const b = await s.join(s.ids.owner)
    const z = makeHeld(b.link.client.doc, '三')
    b.link.client.sendUpdate(z.second)
    await s.settle()
    expect(b.link.client.closeCode).toBeNull()
    const holds = (await s.harness.room.look()).holds
    expect(holds.map((h) => h.by)).toEqual([s.ids.owner])
    b.link.client.sendUpdate(z.first)
    await s.settle()
    expect(s.text()).toContain('保留三')
    // 片づけた保留の項目は、先の編集が後で届いても、見えない（その場で消える）。
    b.link.client.sendUpdate(x.first)
    await s.settle()
    expect(s.text()).not.toContain('保留一')
    expect(s.text()).toContain('一')
    // 黙って消さない: だれの、いくつの項目を片づけたかが出来事に残る（中身は出さない）。
    const cleared = (await s.events()).filter((e) => (e.payload as { reason?: string }).reason === 'hold-cleared')
    expect(cleared).toHaveLength(2)
    expect(cleared.every((e) => e.type === 'text.lost' && (e.payload as { by?: string }).by === s.ids.editor)).toBe(
      true,
    )
    expect(
      cleared.every((e) => ((e.payload as { units?: number }).units ?? 0) > 0 && e.payload.text === undefined),
    ).toBe(true)
  })

  /** 切れていた間の画面で、2つの更新を作る（2つめは1つめに頼る）。2つめは、部屋に先に届くと確かめられない（保留）。 */
  function held(s: DocScene, doc: Y.Doc, label: string, attrs?: Record<string, unknown>) {
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(doc))
    let sv = Y.encodeStateVector(offline)
    docModel.insert(tabBody(offline, s.tabId()), 1, assignIds(parseMarkdown(label)))
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    const para = docModel.blocks(tabBody(offline, s.tabId()))[1] as Y.XmlElement
    ;(docModel.textOf(para, false) as Y.XmlText).insert(0, '保留', attrs)
    return { first, second: Y.encodeStateAsUpdate(offline, sv) }
  }

  test('T2a-2 のレビューの指摘を壊さない: 片づけた保留の項目が危ない中身でも、後で欠けた部分が届いたとき、確かめないまま見える形で当たらない（ほかの人の画面にも届かない）', async () => {
    const s = await open({ tuning: { maxHoldsPerRoom: 1, maxHoldsPerUser: 1, holdStaleMs: 60_000 } })
    const t0 = 1_800_000_000_000
    s.harness.control.now = t0
    await s.fill(MD)
    const watcher = await s.join(s.ids.owner, '見ている人')
    const a = await s.join(s.ids.editor)
    const bad = held(s, a.link.client.doc, '一', { link: { href: 'javascript:alert(1)' } })
    a.link.client.sendUpdate(bad.second)
    await s.settle()
    expect((await s.harness.room.look()).holds).toHaveLength(1)
    await a.link.disconnect()
    s.harness.control.now = t0 + 61_000
    // 別の正しい保留が来て、上限に当たる → 古い保留を片づける。
    const good = held(s, watcher.link.client.doc, '二')
    watcher.link.client.sendUpdate(good.second)
    await s.settle()
    expect((await s.harness.room.look()).holds.map((h) => h.by)).toEqual([s.ids.owner])
    // 欠けていた部分（危ない中身の項目が頼る段落）が、後で届く。
    const late = await s.join(s.ids.editor, '戻ってきた人')
    late.link.client.sendUpdate(bad.first)
    await s.settle()
    const hasUrl = (doc: Y.Doc) => new TextDecoder().decode(Y.encodeStateAsUpdate(doc)).includes('javascript:')
    expect(hasUrl(s.harness.room.document)).toBe(false)
    expect(hasUrl(watcher.link.client.doc)).toBe(false)
    expect(watcher.human.allText()).not.toContain('保留')
    expect(s.text()).toContain('一')
    expect(s.rejections()).toEqual([])
  })

  test('つながっていて新しい保留は片づけない（正しい人の切れていた間の編集を、時間だけで消さない）。上限なら、捨てさせずに 4500 で閉じる', async () => {
    const s = await open({ tuning: { maxHoldsPerRoom: 1, maxHoldsPerUser: 1, holdStaleMs: 60_000 } })
    const t0 = 1_800_000_000_000
    s.harness.control.now = t0
    await s.fill(MD)
    const a = await s.join(s.ids.editor)
    const x = held(s, a.link.client.doc, '一')
    a.link.client.sendUpdate(x.second)
    await s.settle()
    s.harness.control.now = t0 + 10 * 60_000 // つながったまま10分（1時間より前）
    const b = await s.join(s.ids.owner)
    const y = held(s, b.link.client.doc, '二')
    b.link.client.sendUpdate(y.second)
    await s.settle()
    expect(b.link.client.closeCode).toBe(4500)
    expect((await s.harness.room.look()).holds.map((h) => h.by)).toEqual([s.ids.editor])
    // a の欠けた部分が届けば、ふつうに確かめて当たる。
    a.link.client.sendUpdate(x.first)
    await s.settle()
    expect(s.text()).toContain('保留一')
    expect((await s.harness.room.look()).holds).toEqual([])
  })

  test('つながっていても1時間を過ぎた保留は、上限に当たったときに片づける', async () => {
    const s = await open({ tuning: { maxHoldsPerRoom: 1, maxHoldsPerUser: 1 } })
    const t0 = 1_800_000_000_000
    s.harness.control.now = t0
    await s.fill(MD)
    const a = await s.join(s.ids.editor)
    a.link.client.sendUpdate(held(s, a.link.client.doc, '一').second)
    await s.settle()
    s.harness.control.now = t0 + 61 * 60_000
    const b = await s.join(s.ids.owner)
    const y = held(s, b.link.client.doc, '二')
    b.link.client.sendUpdate(y.second)
    await s.settle()
    expect(b.link.client.closeCode).toBeNull()
    expect((await s.harness.room.look()).holds.map((h) => h.by)).toEqual([s.ids.owner])
  })
})

describe('出来事の送り口', () => {
  test('D1 に送れなかった出来事は、部屋の送り口に残り、次の機会に送られる', async () => {
    const s = await open({ tuning: { rescueTtlMs: 0 } })
    await s.fill(MD)
    const p = await s.join()
    const id = idOf(s, '二つめの段落')
    p.link.hold()
    await s.edit({ base_version: await s.rev(), ops: [{ op: 'replace_block', id, markdown: '## 二つめの段落' }] })
    s.harness.control.failReport = 1
    p.human.typeAfter('二つめ', 'Ｚ')
    await s.settle()
    expect((await s.harness.room.look()).docOps?.eventsQueued).toBe(1)
    expect((await s.events()).filter((e) => e.type === 'text.lost')).toHaveLength(0)
    await p.link.release()
    await s.harness.alarm()
    expect((await s.harness.room.look()).docOps?.eventsQueued).toBe(0)
    expect((await s.events()).filter((e) => e.type === 'text.lost').map((e) => e.payload.text)).toEqual(['Ｚ'])
  })
})
