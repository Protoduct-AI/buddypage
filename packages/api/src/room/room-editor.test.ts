// T2a-2: 部屋の、エディターの形の文書（SPEC v05 3章 T2a-2 の行と「形を変える決まり」）。
// 部屋は偽の実行環境（testing.ts）、D1 は bun:sqlite、R2 は偽物。行き先の形は、部屋の数字（tuning）で 2 にする
// （本体の既定は、画面のエディター T2a-5 が入るまで 1）。本物の workerd は test/workerd/room-editor.test.ts。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { assignIds, docModel, listTabs, parseMarkdown, tabBody } from '@app/editor'
import {
  BOARD_RULES_TARGET,
  CLOSE_CODES,
  DOC_RULES,
  type DocRulesVersion,
  ROOM_RULES_VERSION,
  closeAction,
  DOC_EDITOR_RULES,
} from '@app/shared'
import { and, asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { SYSTEM_ACTOR, actorOf } from '../db/actor'
import { artifacts, auditLog, notifications, versions } from '../db/schema'
import { seedArtifact, seedCast } from '../db/seed'
import { nodesToPlainText } from '../doc/convert/plain'
import { docForm, legacyText } from '../doc/read/form'
import { readDocContent } from '../doc/read/tabs'
import { readableContent } from '../routes/public'
import { makeDb, makeR2 } from '../test/harness'
import type { RoomTuning } from './room'
import { countStructs } from './structs'
import { MAX_HOLDS_PER_USER } from './validate'
import { SNAPSHOT_IDLE_MS, type SnapshotBucket, type SnapshotResult, snapshotContentFormat, snapshotIo } from './snapshot'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []
const EDITOR = DOC_RULES.editor

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })

async function setup(o: { target?: DocRulesVersion; tuning?: Partial<RoomTuning> } = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  const fail = { put: 0 }
  const bucket = {
    put: async (...args: Parameters<typeof r2.put>) => {
      if (fail.put > 0) {
        fail.put--
        throw new Error('injected R2 put failure')
      }
      return r2.put(...args)
    },
    head: (key: string) => r2.head(key),
    get: (key: string) => r2.get(key),
  }
  snapshotIo.db = () => db
  snapshotIo.bucket = () => bucket as unknown as SnapshotBucket
  const tuning: Partial<RoomTuning> = { docRulesTarget: o.target ?? EDITOR, ...o.tuning }
  const open = (artifactId: string) => {
    const h = makeRoomHarness(Room, { artifactId, db, tuning })
    h.control.now = NOW
    cleanups.push(() => {
      for (const client of h.clients) {
        client.awareness.destroy()
        client.doc.destroy()
      }
    })
    return h
  }
  const harness = open(cast.doc)
  return { ...cast, db, r2, fail, tuning, harness, open }
}

type Setup = Awaited<ReturnType<typeof setup>>

/** 部屋の文書のエディターの形の中身（最初のタブ）の見える文字。 */
const roomText = (h: RoomHarness) => nodesToPlainText(readDocContent(h.room.document).tabs[0]?.nodes ?? [])
const clientText = (c: FakeClient) => nodesToPlainText(readDocContent(c.doc).tabs[0]?.nodes ?? [])
const tabOf = (doc: Y.Doc) => listTabs(doc)[0]!.id
const root = (c: FakeClient) => tabBody(c.doc, tabOf(c.doc))

async function rows(s: Setup, id = s.doc) {
  return s.db.select().from(versions).where(eq(versions.artifactId, id)).orderBy(asc(versions.versionNo))
}

async function versionBytes(s: Setup, key: string): Promise<Uint8Array> {
  const object = await s.r2.get(key)
  if (!object || !('arrayBuffer' in object)) throw new Error('missing version')
  return new Uint8Array(await object.arrayBuffer())
}

async function ask(h: RoomHarness, id: string, body: unknown): Promise<SnapshotResult> {
  const res = await h.room.fetch(
    new Request(`http://room${ROOM_PATH.snapshot}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
      body: JSON.stringify(body),
    }),
  )
  await h.settle()
  return (await res.json()) as SnapshotResult
}

async function read(h: RoomHarness, id: string, userId: string, kind = 'doc') {
  const res = await h.state.event(
    () =>
      h.room.fetch(
        new Request(`http://room${ROOM_PATH.read}`, {
          method: 'GET',
          headers: { [ROOM_HEADER.name]: id, [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: kind },
        }),
      ),
    { reply: true },
  )
  await h.settle()
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** 段1の文書を、行き先 1（段1のまま）の部屋で作り、行き先を 2 にして部屋を起こし直す。 */
async function stage1Doc(s: Setup, text: string) {
  s.tuning.docRulesTarget = DOC_RULES.plainText
  const a = await s.harness.connect(s.owner, { rules: ROOM_RULES_VERSION })
  a.text.insert(0, text)
  await s.harness.settle()
  expect(s.harness.room.document.getText('body').toString()).toBe(text)
  await s.harness.close(a)
  s.tuning.docRulesTarget = EDITOR
  s.harness.wake()
}

describe('a new document starts in the editor form', () => {
  test('one tab with one empty paragraph; the room speaks rules version 2; a screen of version 2 can edit', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(a.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: true, canEdit: true })
    expect(docForm(s.harness.room.document)).toBe('editor')
    expect(listTabs(s.harness.room.document)).toHaveLength(1)
    expect(readDocContent(s.harness.room.document).tabs[0]!.nodes.map((n) => n.type)).toEqual(['paragraph'])
    // 画面が編集する（エディターの形で）。もう1人に届く。
    const b = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 1, assignIds(parseMarkdown('# 見出し\n\n- 項目\n\n[リンク](https://example.com/)')))
    await s.harness.settle()
    expect(b.rejections()).toEqual([])
    expect(a.rejections()).toEqual([])
    expect(clientText(b)).toBe('\n見出し\n項目\nリンク')
    expect(roomText(s.harness)).toBe(clientText(a))
  })

  test('a board is not touched by the document rules', async () => {
    const s = await setup()
    const board = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'board' })
    const h = s.open(board)
    const c = await h.connect(s.owner, { kind: 'board', rules: BOARD_RULES_TARGET })
    expect(c.hello()).toMatchObject({ kind: 'board', rulesVersion: BOARD_RULES_TARGET, rulesOk: true })
    expect([...h.room.document.share.keys()]).toEqual([])
  })
})

describe('updates outside the rules are refused; only that connection stops', () => {
  test('an element outside the rules: the sender is refused (content) and stops; the other person keeps editing', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    const b = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    const before = Y.encodeStateAsUpdate(s.harness.room.document)
    root(a).insert(0, [new Y.XmlElement('script')])
    await s.harness.settle()
    expect(a.rejections()).toEqual([{ type: 'write-rejected', reason: 'content', detail: 'doc.unknown-node' }])
    expect(Y.encodeStateAsUpdate(s.harness.room.document)).toEqual(before)
    // ほかの人は続けられる。
    docModel.insert(root(b), 1, assignIds(parseMarkdown('Bが打った')))
    await s.harness.settle()
    expect(b.rejections()).toEqual([])
    expect(roomText(s.harness)).toBe('\nBが打った')
    expect(b.closeCode).toBeNull()
    // 断った接続からの続きの更新は、つなぎ直すまで受けない（続きの更新は、断った分に頼るため）。
    docModel.insert(root(a), 0, assignIds(parseMarkdown('A の続き')))
    await s.harness.settle()
    expect(roomText(s.harness)).toBe('\nBが打った')
  })

  test('an unsafe link is refused the same way (and the room never stores it)', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('リンクの段落')))
    await s.harness.settle()
    const text = docModel.texts(docModel.blocks(root(a))[0]!)[0]!
    text.format(0, 2, { link: { href: 'javascript:alert(1)' } })
    await s.harness.settle()
    expect(a.rejections().map((r) => r.detail)).toEqual(['doc.unsafe-url'])
    expect(JSON.stringify(readDocContent(s.harness.room.document))).not.toContain('javascript')
  })

  test('a person may not add or delete tabs, or write the old plain text field', async () => {
    const s = await setup()
    for (const fn of [
      (c: FakeClient) => c.doc.getArray('tabs').delete(0, 1),
      (c: FakeClient) => c.doc.getText('body').insert(0, 'old'),
      (c: FakeClient) => c.doc.getMap('meta').set('title', 'x'),
    ]) {
      const c = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
      fn(c)
      await s.harness.settle()
      expect(c.rejections()).toHaveLength(1)
      await s.harness.close(c)
    }
    expect(listTabs(s.harness.room.document)).toHaveLength(1)
    expect(docForm(s.harness.room.document)).toBe('editor')
  })
})

describe('completion condition (1): an update that cannot be checked yet is never a reason to discard', () => {
  test('an attribute changed while offline, then changed again right after reconnecting (the second arrives first): held, not refused; both land', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('# 見出し')))
    await s.harness.settle()
    // 切れていた間の画面（部屋の今の中身を持っている）。
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(s.harness.room.document))
    const heading = () => docModel.blocks(tabBody(offline, tabOf(offline)))[0]!
    let sv = Y.encodeStateVector(offline)
    heading().setAttribute('level', 2)
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    heading().setAttribute('level', 3)
    const second = Y.encodeStateAsUpdate(offline, sv)
    const b = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    b.sendUpdate(second) // つなぎ直しの直後の変更が、切れていた間の変更より先に届いた
    await s.harness.settle()
    expect(b.rejections()).toEqual([])
    expect(b.closeCode).toBeNull()
    expect((await s.harness.room.look()).holds).toHaveLength(1)
    b.sendUpdate(first)
    await s.harness.settle()
    expect(b.rejections()).toEqual([])
    const look = await s.harness.room.look()
    expect(look.holds).toEqual([])
    expect(look.hasPending).toBe(false)
    expect(
      docModel.blocks(tabBody(s.harness.room.document, tabOf(s.harness.room.document)))[0]!.getAttribute('level'),
    ).toBe(3)
    expect(a.closeCode).toBeNull()
  })

  test('a held item that turns out unsafe is taken back out by the room (a delete through the same path); nobody is cut off', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('![絵](attachment:0123456789abcdef0123456789abcdef)')))
    await s.harness.settle()
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(s.harness.room.document))
    const image = () => docModel.blocks(tabBody(offline, tabOf(offline)))[0]!
    let sv = Y.encodeStateVector(offline)
    image().setAttribute('attachment', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    image().setAttribute('attachment', 'https://tracker.example/pixel.png')
    const second = Y.encodeStateAsUpdate(offline, sv)
    const b = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    b.sendUpdate(second)
    await s.harness.settle()
    // 開いている人（a）の画面が、決まりに合わない値を一瞬でも受け取らないこと（レビューの指摘 1: 配る前に打ち消す）。
    const seen: unknown[] = []
    a.doc.on('update', () => seen.push(docModel.blocks(root(a))[0]?.getAttribute('attachment')))
    const before = a.docMessages
    b.sendUpdate(first)
    await s.harness.settle()
    expect(b.rejections()).toEqual([])
    expect((await s.harness.room.look()).holds).toEqual([])
    const img = () => docModel.blocks(tabBody(s.harness.room.document, tabOf(s.harness.room.document)))[0]!
    expect(img().getAttribute('attachment')).toBeUndefined()
    // 打ち消しは、保留が解けた差分と1通にまとめて配られている（開いている人の画面からも消える）。
    expect(docModel.blocks(root(a))[0]!.getAttribute('attachment')).toBeUndefined()
    expect(seen).not.toContain('https://tracker.example/pixel.png')
    expect(a.docMessages - before).toBe(1)
  })

  /** 届けない先の変更に頼る更新（確かめられない。毎回、別の利用者の番号で作る）。 */
  function unresolvable(h: RoomHarness): Uint8Array {
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(h.room.document))
    const heading = docModel.blocks(tabBody(offline, tabOf(offline)))[0]!
    heading.setAttribute('level', 2 as never)
    const sv = Y.encodeStateVector(offline)
    heading.setAttribute('level', 3 as never)
    return Y.encodeStateAsUpdate(offline, sv)
  }

  test('holds are capped per person; over the cap the sender is closed with 4500 (keep local edits, retry), never told to discard', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('# 見出し')))
    await s.harness.settle()
    const b = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    for (let i = 0; i < MAX_HOLDS_PER_USER; i++) {
      b.sendUpdate(unresolvable(s.harness))
      await s.harness.settle()
    }
    expect((await s.harness.room.look()).holds).toHaveLength(MAX_HOLDS_PER_USER)
    expect(b.closeCode).toBeNull()
    b.sendUpdate(unresolvable(s.harness))
    await s.harness.settle()
    expect((await s.harness.room.look()).holds).toHaveLength(MAX_HOLDS_PER_USER)
    expect(b.rejections()).toEqual([])
    expect(b.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(closeAction(b.closeCode ?? undefined)).toBe('keep-and-retry')
    expect(b.notices.filter((n) => n.type === 'bye')).toEqual([
      { type: 'bye', reason: 'holds-full', code: CLOSE_CODES.saveFailed },
    ])
    // ほかの人は続けられる。
    docModel.insert(root(a), 1, assignIds(parseMarkdown('A は続けられる')))
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(roomText(s.harness)).toContain('A は続けられる')
  })

  test('when others have filled the room-wide cap, a correct person reconnecting with offline edits is not told to discard (completion condition 1)', async () => {
    const s = await setup({ tuning: { maxHoldsPerRoom: 2 } })
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('# 見出し')))
    await s.harness.settle()
    const b = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    for (let i = 0; i < 2; i++) {
      b.sendUpdate(unresolvable(s.harness))
      await s.harness.settle()
    }
    expect((await s.harness.room.look()).holds).toHaveLength(2)
    // 正しい人（a）の、切れていた間の変更の続きが、先の変更より先に届いた。
    const local = unresolvable(s.harness)
    const mine = clientText(a)
    a.sendUpdate(local)
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    expect(a.closeCode).toBe(CLOSE_CODES.saveFailed)
    expect(closeAction(a.closeCode ?? undefined)).toBe('keep-and-retry')
    // 手元の文書はそのまま（画面は、これを持ってつなぎ直す）。
    expect(clientText(a)).toBe(mine)
  })
})

describe('a stage 1 document is converted once when the room loads it', () => {
  test('the same text becomes paragraphs (CRLF, control characters); the version before is kept; old screens must reload', async () => {
    const s = await setup()
    await stage1Doc(s, '一行目\r\n二\u0007行目\n\n四行目')
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(a.hello()).toMatchObject({ rulesVersion: DOC_EDITOR_RULES, rulesOk: true, canEdit: true })
    expect(roomText(s.harness)).toBe('一行目\n二行目\n\n四行目')
    expect(clientText(a)).toBe('一行目\n二行目\n\n四行目')
    expect(legacyText(s.harness.room.document)).toBe('')
    // 変える前の版が残っている（自動の写しの前倒し。システムが作った）。中身は段1の形の文字のまま。
    const [v1, ...more] = await rows(s)
    expect(more).toEqual([])
    expect(v1).toMatchObject({ trigger: 'auto', contentFormat: 'yjs-update-v1;rules=1', actorVia: 'system' })
    const old = new Y.Doc()
    Y.applyUpdate(old, await versionBytes(s, v1!.storageKey))
    expect(old.getText('body').toString()).toBe('一行目\r\n二\u0007行目\n\n四行目')
    // 古い画面（前の束を開いたままのタブ。版 1 を名乗る）は、編集を始められず、読み直しを促される。TE-0 から、部屋は
    // 中身を送らずに閉じる（部屋より古い決まりの画面。room-gate.test.ts）。
    const stale = await s.harness.connect(s.editor, { rules: ROOM_RULES_VERSION })
    expect(stale.hello()).toMatchObject({ rulesOk: false, canEdit: false, rulesVersion: DOC_EDITOR_RULES })
    expect(stale.closeCode).not.toBeNull()
    expect(stale.doc.getText('body').toString()).toBe('')
    expect(legacyText(s.harness.room.document)).toBe('')
  })

  test('converting again does nothing: waking the room, more connections, more reads', async () => {
    const s = await setup()
    await stage1Doc(s, 'a\nb')
    await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    const converted = (s.harness.room as unknown as { store: { kvGet(k: string): string | null } }).store.kvGet(
      'doc:converted-from',
    )
    for (let i = 0; i < 3; i++) {
      s.harness.wake()
      const c = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
      expect(clientText(c)).toBe('a\nb')
    }
    // 改訂番号は見ない: 起こし直した部屋に、開いたままの画面が「消した印」を送り直すと、中身が変わらなくても番号が進む
    // （段1からある動き。更新を当てる道＝T2a-3 に報告）。変えた記録が1つのまま、タブが1つのまま、を見る。
    expect(
      (s.harness.room as unknown as { store: { kvGet(k: string): string | null } }).store.kvGet('doc:converted-from'),
    ).toBe(converted)
    expect(listTabs(s.harness.room.document)).toHaveLength(1)
    expect(await rows(s)).toHaveLength(1)
  })

  test('a failure between the version and the conversion: the room does not open; the retry writes no second version and converts once', async () => {
    const s = await setup()
    await stage1Doc(s, '途中で落ちる')
    s.harness.control.failProbe = 1 // 変える更新が入らない（版は写した後）
    const first = await s.harness.connectRaw(s.owner, { rules: DOC_EDITOR_RULES })
    expect(first.res.status).toBe(503)
    expect(await rows(s)).toHaveLength(1)
    expect(docForm(s.harness.room.document)).toBe('plain')
    s.harness.wake()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(clientText(a)).toBe('途中で落ちる')
    expect(await rows(s)).toHaveLength(1)
    expect(listTabs(s.harness.room.document)).toHaveLength(1)
  })

  test('the version landed in D1 but the room forgot it (crash before noting it): the same mark returns that version; no second row', async () => {
    const s = await setup()
    await stage1Doc(s, '印で見分ける')
    s.harness.control.failProbe = 1
    expect((await s.harness.connectRaw(s.owner, { rules: DOC_EDITOR_RULES })).res.status).toBe(503)
    // 部屋が「写した改訂番号」を覚える前に落ちたまね（印は残る）。
    ;(s.harness.room as unknown as { store: { kvDelete(k: string): void } }).store.kvDelete('snapshot:rev')
    s.harness.wake()
    await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(await rows(s)).toHaveLength(1)
    expect(roomText(s.harness)).toBe('印で見分ける')
  })

  test('if the version before converting cannot be saved, nothing is converted and the room stays closed (it opens once R2 is back)', async () => {
    const s = await setup()
    await stage1Doc(s, 'R2 が落ちている')
    s.fail.put = 1
    expect((await s.harness.connectRaw(s.owner, { rules: DOC_EDITOR_RULES })).res.status).toBe(503)
    expect(docForm(s.harness.room.document)).toBe('plain')
    expect(await rows(s)).toHaveLength(0)
    s.harness.wake()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(clientText(a)).toBe('R2 が落ちている')
    expect(await rows(s)).toHaveLength(1)
  })

  test('nothing new since the last version: no extra version is written before converting', async () => {
    const s = await setup()
    await stage1Doc(s, '版はもうある')
    s.tuning.docRulesTarget = DOC_RULES.plainText
    s.harness.wake()
    expect(await ask(s.harness, s.doc, { trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({
      ok: true,
      versionNo: 1,
    })
    s.tuning.docRulesTarget = EDITOR
    s.harness.wake()
    await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(await rows(s)).toHaveLength(1)
    expect(roomText(s.harness)).toBe('版はもうある')
  })

  test('over the limit after converting: not converted; opens read-only (frozen); the admins are told once; reading still works', async () => {
    const s = await setup({ tuning: { maxStructs: 20 } })
    await stage1Doc(s, Array.from({ length: 10 }, (_, i) => `行${i}`).join('\n'))
    const a = await s.harness.connect(s.owner, { rules: ROOM_RULES_VERSION })
    expect(a.hello()).toMatchObject({ frozen: true, canEdit: false, rulesVersion: ROOM_RULES_VERSION })
    expect(docForm(s.harness.room.document)).toBe('plain')
    a.text.insert(0, 'x')
    await s.harness.settle()
    expect(a.rejections().map((r) => r.reason)).toEqual(['frozen'])
    const audits = await s.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.targetId, s.doc), eq(auditLog.action, 'room.damaged')))
    expect(audits).toHaveLength(1)
    expect(audits[0]!.detail).toMatchObject({ reason: 'convert_over_limit' })
    expect((await s.db.select().from(notifications).where(eq(notifications.artifactId, s.doc))).length).toBeGreaterThan(
      0,
    )
    // 起こし直しても、知らせは1回だけ。変えようともしない。
    s.harness.wake()
    await s.harness.connect(s.editor, { rules: ROOM_RULES_VERSION })
    expect(
      await s.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.targetId, s.doc), eq(auditLog.action, 'room.damaged'))),
    ).toHaveLength(1)
    const r = await read(s.harness, s.doc, s.owner)
    expect(r.body).toMatchObject({ ok: true, form: 'plain', frozen: true })
    expect(nodesToPlainText((r.body.tabs as { nodes: never[] }[])[0]!.nodes)).toBe(
      Array.from({ length: 10 }, (_, i) => `行${i}`).join('\n'),
    )
    expect(await rows(s)).toHaveLength(0)
  })

  test('an empty stage 1 document (opened before, never typed in) becomes one empty paragraph', async () => {
    const s = await setup()
    s.tuning.docRulesTarget = DOC_RULES.plainText
    const a = await s.harness.connect(s.owner, { rules: ROOM_RULES_VERSION })
    await s.harness.close(a)
    s.tuning.docRulesTarget = EDITOR
    s.harness.wake()
    await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(readDocContent(s.harness.room.document).tabs[0]!.nodes.map((n) => n.type)).toEqual(['paragraph'])
  })
})

describe('old-form versions go through the same conversion: restore, copy, public link', () => {
  test('restoring the version from before the conversion: the text comes back once, as paragraphs (not empty, not doubled)', async () => {
    const s = await setup()
    await stage1Doc(s, '元の一行目\n元の二行目')
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('# 後から足した')))
    await s.harness.settle()
    expect(await ask(s.harness, s.doc, { trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({
      versionNo: 2,
    })
    const restored = await ask(s.harness, s.doc, {
      trigger: 'restore',
      actor: actorOf(session(s.owner)),
      restoredFrom: 1,
    })
    expect(restored).toMatchObject({ ok: true, versionNo: 3 })
    expect(roomText(s.harness)).toBe('元の一行目\n元の二行目')
    expect(clientText(a)).toBe('元の一行目\n元の二行目')
    expect(listTabs(s.harness.room.document)).toHaveLength(1)
    expect(legacyText(s.harness.room.document)).toBe('')
    // 戻した後の版はエディターの形。戻した先から、さらに版2（エディターの形）へも戻れる。
    expect((await rows(s))[2]!.contentFormat).toBe(snapshotContentFormat(DOC_EDITOR_RULES))
    expect(
      await ask(s.harness, s.doc, { trigger: 'restore', actor: actorOf(session(s.owner)), restoredFrom: 2 }),
    ).toMatchObject({ ok: true })
    expect(roomText(s.harness)).toBe('後から足した\n元の一行目\n元の二行目')
  })

  test('a copy that starts from an old-form version opens in the editor form with the same text; no extra version', async () => {
    const s = await setup({ target: DOC_RULES.plainText })
    const a = await s.harness.connect(s.owner, { rules: ROOM_RULES_VERSION })
    a.text.insert(0, '写される文\n二行目')
    await s.harness.settle()
    expect(await ask(s.harness, s.doc, { trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({
      versionNo: 1,
    })
    const [source] = await rows(s)
    const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'doc' })
    await s.db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
    await s.db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: s.doc, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    s.tuning.docRulesTarget = EDITOR
    const copy = s.open(target)
    const c = await copy.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(clientText(c)).toBe('写される文\n二行目')
    expect(docForm(copy.room.document)).toBe('editor')
    copy.control.now = NOW + SNAPSHOT_IDLE_MS
    await copy.alarm()
    expect(await rows(s, target)).toHaveLength(1)
    expect(
      await s.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.targetId, target), eq(auditLog.action, 'room.damaged'))),
    ).toEqual([])
  })

  test('the public content of the version before and the version after the conversion both show the text', async () => {
    const s = await setup()
    await stage1Doc(s, '公開の一行目\n二行目')
    await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(await ask(s.harness, s.doc, { trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({
      versionNo: 2,
    })
    const [before, after] = await rows(s)
    const a = readableContent('doc', before!.contentFormat, await versionBytes(s, before!.storageKey))
    const b = readableContent('doc', after!.contentFormat, await versionBytes(s, after!.storageKey))
    expect(a).toMatchObject({ text: '公開の一行目\n二行目' })
    expect(b).toEqual(a)
  })
})

describe('the read port (current revision and content)', () => {
  test('answers people with a role (with the room revision); never answers someone without access; 503 when access cannot be checked', async () => {
    const s = await setup()
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 1, assignIds(parseMarkdown('読む口')))
    await s.harness.settle()
    const rev = (await s.harness.room.look()).store.rev
    for (const user of [s.owner, s.editor, s.viewer, s.commenter]) {
      const r = await read(s.harness, s.doc, user)
      expect(r.status).toBe(200)
      expect(r.body).toMatchObject({
        ok: true,
        kind: 'doc',
        rev,
        rulesVersion: DOC_EDITOR_RULES,
        form: 'editor',
        frozen: false,
      })
      expect(nodesToPlainText((r.body.tabs as { nodes: never[] }[])[0]!.nodes)).toBe('\n読む口')
    }
    const outsider = await read(s.harness, s.doc, s.outsider)
    expect(outsider.status).toBe(404)
    expect(JSON.stringify(outsider.body)).not.toContain('読む口')
    s.harness.control.failAccess = 1
    expect((await read(s.harness, s.doc, s.owner)).status).toBe(503)
  })

  test('someone without access does not make the room load (or convert) the document', async () => {
    const s = await setup()
    await stage1Doc(s, 'まだ変えない')
    expect((await read(s.harness, s.doc, s.outsider)).status).toBe(404)
    expect(docForm(s.harness.room.document)).toBe('plain')
    expect(await rows(s)).toHaveLength(0)
  })

  test('an agent reading a never-opened stage 1 document first: the room converts it first (the same path as a person)', async () => {
    const s = await setup()
    await stage1Doc(s, 'エージェントが先に読む')
    const r = await read(s.harness, s.doc, s.editor)
    expect(r.body).toMatchObject({ ok: true, form: 'editor', rulesVersion: DOC_EDITOR_RULES })
    expect(nodesToPlainText((r.body.tabs as { nodes: never[] }[])[0]!.nodes)).toBe('エージェントが先に読む')
    expect(await rows(s)).toHaveLength(1)
    // そのあと人が開いても、二重に変えない。
    s.harness.wake()
    const c = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(clientText(c)).toBe('エージェントが先に読む')
    expect(await rows(s)).toHaveLength(1)
  })

  test('a malformed read request is refused', async () => {
    const s = await setup()
    const res = await s.harness.room.fetch(
      new Request(`http://room${ROOM_PATH.read}`, { method: 'GET', headers: { [ROOM_HEADER.name]: s.doc } }),
    )
    expect(res.status).toBe(400)
  })
})

describe('the room keeps the stage 1 rules while the target is the plain form (production default until T2a-5)', () => {
  test('no conversion, rules version 1, plain text edits as before', async () => {
    const s = await setup({ target: DOC_RULES.plainText })
    const a = await s.harness.connect(s.owner, { rules: ROOM_RULES_VERSION })
    expect(a.hello()).toMatchObject({ rulesVersion: ROOM_RULES_VERSION, rulesOk: true, canEdit: true })
    a.text.insert(0, 'まだ素の文字')
    await s.harness.settle()
    expect(s.harness.room.document.getText('body').toString()).toBe('まだ素の文字')
    expect(docForm(s.harness.room.document)).toBe('plain')
    // エディターの形を名乗る画面は、まだ書けない。
    const next = await s.harness.connect(s.editor, { rules: DOC_EDITOR_RULES })
    expect(next.hello()).toMatchObject({ rulesOk: false, canEdit: false })
    expect(SYSTEM_ACTOR.actorVia).toBe('system')
  })
})

// T2b-17（SPEC v08 2f 章 F14）: 文書にも構造の数の知らせ（8 割・いっぱい）が届き、いっぱいの後は、複製して続けられる
// （複製したばかりの文書は、今の中身だけから始まり、構造の数を引き継がない）。
describe('T2b-17: a document near or at the struct limit can be continued by copying it', () => {
  test('near and full are told; a full write is refused; a fresh copy starts small, has the same content, and takes writes', async () => {
    const LIMIT = 400
    const s = await setup({ tuning: { maxStructs: LIMIT } })
    const a = await s.harness.connect(s.owner, { rules: DOC_EDITOR_RULES })
    docModel.insert(root(a), 0, assignIds(parseMarkdown('# 題\n\n書式を何度も付け外しする段落')))
    await s.harness.settle()
    expect(a.rejections()).toEqual([])
    const text = (root(a).get(1) as Y.XmlElement).get(0) as Y.XmlText
    // 書式の付け外しで構造を増やす（TC-2 の測りで、操作1回で構造が1〜2増える場面）。断られるまで。
    for (let i = 0; i < 400 && a.rejections().length === 0; i++) {
      a.doc.transact(() => text.format(0, 2, { italic: i % 2 === 0 ? {} : null }))
      await s.harness.settle()
    }
    expect(a.noticeTypes()).toContain('capacity')
    expect(a.notices).toContainEqual({ type: 'capacity', level: 'near' })
    // いっぱい: 当てると上限を越える書き込みは断る（画面は手元を捨てて取り直し、送れなかった文字を見せる）。
    expect(a.rejections()[0]).toMatchObject({ reason: 'too-many-parts' })
    const sourceStructs = countStructs(s.harness.room.document)
    expect(sourceStructs).toBeGreaterThan(LIMIT * 0.8)
    const sourceContent = readDocContent(s.harness.room.document)

    // 版にして、複製する（複製の経路と同じく、版の行を写し、複製の印を付ける）。
    expect(await ask(s.harness, s.doc, { trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({
      ok: true,
    })
    const source = (await rows(s)).at(-1)!
    const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: 'doc' })
    await s.db.insert(versions).values({ ...source, artifactId: target, versionNo: 1, rev: 0 })
    await s.db
      .update(artifacts)
      .set({ currentVersion: 1, copiedFromArtifactId: s.doc, copiedFromVersion: 1 })
      .where(eq(artifacts.id, target))
    const copy = s.open(target)
    const c = await copy.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(c.hello()).toMatchObject({ canEdit: true })
    // 構造の数が減っている（今の中身だけ）。中身は同じ。知らせは来ない（8 割より下）。
    const copyStructs = countStructs(copy.room.document)
    expect(copyStructs).toBeLessThan(LIMIT * 0.1)
    expect(readDocContent(copy.room.document)).toEqual(sourceContent)
    expect(c.noticeTypes()).not.toContain('capacity')
    // 写しでは書ける。
    docModel.insert(root(c), 2, assignIds(parseMarkdown('写しで続ける')))
    await copy.settle()
    expect(c.rejections()).toEqual([])
    expect(nodesToPlainText(readDocContent(copy.room.document).tabs[0]!.nodes)).toContain('写しで続ける')
    // 起き直しても、版から始め直さない（書いた分が残る）。
    await copy.close(c)
    copy.wake()
    const again = await copy.connect(s.owner, { rules: DOC_EDITOR_RULES })
    expect(clientText(again)).toContain('写しで続ける')
    // 元の文書は変わらない。
    expect(readDocContent(s.harness.room.document)).toEqual(sourceContent)
  })
})
