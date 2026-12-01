// 1つの版の中身を読む経路（routes/versions.ts の GET /api/artifacts/:id/versions/:n。T2b-3）のテスト。
// 版の写しは R2（偽物）に、版の行は D1（bun:sqlite）に置く。部屋は使わない（読むだけの経路は部屋に頼まない）。
// 「誰か」は、本体のログインの門を通った後の値として入れる（versions.test.ts と同じ形）。

import { describe, expect, test } from 'bun:test'
import { type DocNode, addTab, assignIds, docModel, tabBody } from '@app/editor'
import { type ApiKeyScope, DOC_TEXT_FIELD } from '@app/shared'
import { boardKv } from '@app/board'
import { addSheet, deleteSheet, patchStyles, readBookView, setColumnWidths, setInput } from '@app/sheet'
import { createDeck, deleteSlide, setLayout } from '@app/slides'
import { Hono } from 'hono'
import * as Y from 'yjs'
import { onError } from '../db/client'
import { seedApiKey, seedArtifact, seedCast, seedShare, seedVersion } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import { el } from '../test/board'
import { makeDb, makeR2 } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { VERSION_READERS } from './version-content'
import { createVersionRoutes } from './versions'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'

function legacyBytes(text: string): Uint8Array {
  const doc = new Y.Doc()
  doc.getText(DOC_TEXT_FIELD).insert(0, text)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

function editorBytes(tabs: { title: string; nodes: DocNode[] }[]): Uint8Array {
  const doc = new Y.Doc()
  for (const tab of tabs) {
    const id = addTab(doc, tab.title)
    docModel.insert(tabBody(doc, id), 0, assignIds(tab.nodes))
  }
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

async function fixture() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    FILES: r2,
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  const app = new Hono<AppEnv>()
  app.onError(onError)
  const people = new Map<string, Person>()
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  const roomCalls: unknown[] = []
  app.route(
    '/api',
    createVersionRoutes({
      now: () => NOW,
      bucket: () => r2 as unknown as R2Bucket,
      async requestSnapshot() {
        roomCalls.push('snapshot')
        throw new Error('test: the room must not be reached')
      },
    }),
  )
  let sequence = 0
  async function request(method: string, path: string, as: Person | string = cast.owner) {
    const name = String(++sequence)
    people.set(name, typeof as === 'string' ? { userId: as, via: 'session', loginProvider: 'access' } : as)
    try {
      return await app.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'X-Fixture-Person': name, 'Content-Type': 'application/json' },
          body: method === 'POST' ? '{}' : undefined,
        },
        env,
      )
    } finally {
      people.delete(name)
    }
  }
  /** 版を1つ置く（写しを R2 に、行を D1 に）。 */
  async function version(
    artifactId: string,
    bytes: Uint8Array,
    o: { format?: string; title?: string | null; storeBytes?: Uint8Array | null } = {},
  ) {
    const contentHash = await sha256HexOfBytes(bytes)
    const storageKey = `${contentKey(contentHash)}-${Math.random().toString(36).slice(2)}`
    if (o.storeBytes !== null) await r2.put(storageKey, o.storeBytes ?? bytes)
    return seedVersion(db, {
      artifactId,
      contentHash,
      storageKey,
      contentFormat: o.format ?? 'yjs-update-v1;rules=2',
      title: o.title ?? 'Plan',
      actorVia: 'session',
      actorUserId: cast.owner,
    })
  }
  const apiKey = async (scopes: ApiKeyScope[], userId = cast.owner): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes,
    credentialId: await seedApiKey(db, { userId, scopes, createdAt: NOW }),
  })
  return { db, cast, r2, request, version, apiKey, roomCalls }
}

const body = async (res: Response) => (await res.json()) as Record<string, unknown>

describe('who can read an earlier version', () => {
  test('the owner, an editor, a commenter, a viewer and guests with a share can read it', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.doc, legacyBytes('hello'))
    for (const who of [
      t.cast.owner,
      t.cast.editor,
      t.cast.commenter,
      t.cast.viewer,
      t.cast.guestEditor,
      t.cast.guestCommenter,
      t.cast.guestViewer,
    ]) {
      const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, who)
      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    }
  })

  test('people without a role get the same 404 as a version that does not exist', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.doc, legacyBytes('secret words'))
    const missing = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n + 5}`)
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual(NOT_FOUND_BODY)
    for (const who of [
      t.cast.outsider,
      t.cast.member,
      t.cast.removed,
      t.cast.guestNoShare,
      t.cast.admin,
      t.cast.orgOwner,
    ]) {
      const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, who)
      expect(res.status).toBe(404)
      const text = await res.text()
      expect(JSON.parse(text)).toEqual(NOT_FOUND_BODY)
      expect(text).not.toContain('secret')
    }
    // 止めた利用者は、どの経路でも 403（authz の決まり）。中身は出ない。
    const stopped = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, t.cast.inactive)
    expect(stopped.status).toBe(403)
    expect(await stopped.text()).not.toContain('secret')
  })

  test('a viewer can read a version but cannot restore it, and the room is never asked', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.doc, legacyBytes('v1'))
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, t.cast.viewer)).status).toBe(200)
    const restore = await t.request('POST', `/artifacts/${t.cast.doc}/versions/${n}/restore`, t.cast.viewer)
    expect(restore.status).toBe(403)
    expect(t.roomCalls).toHaveLength(0)
  })

  test('a share pinned to one version, a revoked share and an expired share do not open other versions', async () => {
    const t = await fixture()
    const one = await t.version(t.cast.doc, legacyBytes('one'))
    const two = await t.version(t.cast.doc, legacyBytes('two'))
    await seedShare(t.db, {
      artifactId: t.cast.doc,
      userId: t.cast.member,
      role: 'viewer',
      createdBy: t.cast.owner,
      pinnedVersion: one,
    })
    await seedShare(t.db, {
      artifactId: t.cast.doc,
      userId: t.cast.outsider,
      role: 'editor',
      createdBy: t.cast.owner,
      revokedAt: NOW - 1,
    })
    await seedShare(t.db, {
      artifactId: t.cast.doc,
      userId: t.cast.guestNoShare,
      role: 'viewer',
      createdBy: t.cast.owner,
      expiresAt: NOW - 1,
    })
    for (const who of [t.cast.member, t.cast.outsider, t.cast.guestNoShare]) {
      for (const n of [one, two]) {
        expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, who)).status).toBe(404)
      }
    }
  })

  test('a trashed document shows no version to anyone, its owner included', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.trashed, legacyBytes('in the trash'))
    for (const who of [t.cast.owner, t.cast.viewer]) {
      expect((await t.request('GET', `/artifacts/${t.cast.trashed}/versions/${n}`, who)).status).toBe(404)
    }
  })

  test('the version number belongs to the document in the path (not another document)', async () => {
    const t = await fixture()
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.outsider })
    const n = await t.version(other, legacyBytes('not yours'))
    const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`)
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('not yours')
  })

  test('an API key needs artifacts:read; with it, it reads like its person', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.doc, legacyBytes('for agents'))
    const reader = await t.apiKey(['artifacts:read'], t.cast.viewer)
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, reader)).status).toBe(200)
    const noRead = await t.apiKey(['comments:reply'], t.cast.owner)
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, noRead)).status).toBe(403)
    const outsiderKey = await t.apiKey(['artifacts:read'], t.cast.outsider)
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, outsiderKey)).status).toBe(404)
  })

  test('a bad version number is refused before anything is read', async () => {
    const t = await fixture()
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/abc`)).status).toBe(422)
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/0`)).status).toBe(422)
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/versions/-1`)).status).toBe(422)
    expect((await t.request('GET', `/artifacts/bad id/versions/1`)).status).toBe(404)
  })
})

describe('what an earlier version shows', () => {
  test('a stage 1 version (plain text) is shown through the same conversion as the room uses', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.doc, legacyBytes('一行目\n二行目\n\n三行目'), { format: 'yjs-update-v1;rules=1' })
    const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, t.cast.viewer)
    expect(res.status).toBe(200)
    const data = await body(res)
    expect(data.kind).toBe('doc')
    expect(data.notice).toBe('unverified_user_content')
    const content = data.content as { type: string; form: string; tabs: { title: string; blocks: unknown[] }[] }
    expect(content.type).toBe('doc')
    expect(content.form).toBe('plain')
    expect(content.tabs).toHaveLength(1)
    const text = JSON.stringify(content.tabs[0].blocks)
    expect(text).toContain('一行目')
    expect(text).toContain('三行目')
    expect(content.tabs[0].blocks.every((b) => (b as { type: string }).type === 'paragraph')).toBe(true)
  })

  test('an editor version shows every tab; dangerous links have no href; no block ids or unknown attributes', async () => {
    const t = await fixture()
    const bytes = editorBytes([
      {
        title: '本文',
        nodes: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '見出し' }] },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'bad link',
                marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
              },
              { type: 'text', text: ' good link', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
            ],
          },
        ],
      },
      { title: 'メモ', nodes: [{ type: 'paragraph', content: [{ type: 'text', text: '二つ目のタブ' }] }] },
    ])
    const n = await t.version(t.cast.doc, bytes)
    const data = await body(await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`, t.cast.viewer))
    const content = data.content as { form: string; tabs: { title: string; blocks: unknown[] }[]; skipped: number }
    expect(content.form).toBe('editor')
    expect(content.tabs.map((tab) => tab.title)).toEqual(['本文', 'メモ'])
    expect(content.skipped).toBe(0)
    const text = JSON.stringify(content.tabs)
    expect(text).not.toContain('javascript')
    expect(text).toContain('https://example.com')
    expect(text).toContain('noopener')
    expect(text).not.toMatch(/"id"/)
    expect(text).toContain('二つ目のタブ')
  })

  test('the answer has the version row (who, when, title) and no email, storage key or hash', async () => {
    const t = await fixture()
    const n = await t.version(t.cast.doc, legacyBytes('x'), { title: 'そのときの題' })
    const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${n}`)
    const text = await res.text()
    const data = JSON.parse(text)
    expect(data.version.versionNo).toBe(n)
    expect(data.version.title).toBe('そのときの題')
    expect(data.version.createdBy.kind).toBe('person')
    expect(data.currentVersion).toBe(n)
    expect(text).not.toMatch(/@example|versions\/|contentHash|storageKey|[0-9a-f]{64}/)
  })

  test('content that is missing, does not match its hash, or has an unknown format is not shown', async () => {
    const t = await fixture()
    const gone = await t.version(t.cast.doc, legacyBytes('gone'), { storeBytes: null })
    const swapped = await t.version(t.cast.doc, legacyBytes('real'), { storeBytes: legacyBytes('swapped in') })
    const odd = await t.version(t.cast.doc, legacyBytes('odd'), { format: 'yjs-update-v9' })
    const junk = new Uint8Array([1, 2, 3, 4, 5, 250, 251])
    const broken = await t.version(t.cast.doc, junk)
    const r1 = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${gone}`)
    expect(r1.status).toBe(503)
    const r2 = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${swapped}`)
    expect(r2.status).toBe(503)
    expect(await r2.text()).not.toContain('swapped')
    const r3 = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${odd}`)
    expect(r3.status).toBe(422)
    expect((await body(r3)).error).toBe('version_unreadable')
    const r4 = await t.request('GET', `/artifacts/${t.cast.doc}/versions/${broken}`)
    expect(r4.status).toBe(422)
  })

  test('every kind has a viewer (TC-8); a kind outside the table still answers 422 version_view_unavailable', async () => {
    expect(Object.keys(VERSION_READERS).sort()).toEqual(['board', 'doc', 'page', 'sheet', 'slides'])
    // 表に無い種類（これから作る種類）は読まない（経路は 422 version_view_unavailable）。
    const { readVersionContent } = await import('./version-content')
    expect(readVersionContent('folder', 'yjs-update-v1', legacyBytes('x'))).toEqual({
      ok: false,
      reason: 'unsupported',
    })
  })

  test('a kind name from the row never reaches an object property of the table (toString, __proto__)', async () => {
    const { readVersionContent } = await import('./version-content')
    for (const kind of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
      expect(readVersionContent(kind, 'yjs-update-v1', legacyBytes('x'))).toEqual({ ok: false, reason: 'unsupported' })
    }
  })
})

// ---------------------------------------------------------------------------------------------
// TC-8: ボード・スライド・シート・ページの版（v08 の A8）。公開リンクと同じ読み口で、消した中身・隠れた欄・内部の ID を出さない。
// ---------------------------------------------------------------------------------------------

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })

/** ボード: 生きた n1・n2、消した n3（中身に「deleted secret」）、公開しない項目つきの n2。 */
function boardBytes(): Uint8Array {
  const doc = new Y.Doc()
  const m = boardKv(doc)
  m.set('n1', el('n1', { index: 'a1' }))
  m.set('n2', { ...el('n2', { index: 'a2' }), extra: 'not public' } as never)
  m.set('n3', { ...el('n3', { index: 'a3', link: 'https://deleted-secret.example' }), isDeleted: true, version: 2 })
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

/** スライド: 2枚目は two_column → content に替えて body2（右）が隠れた欄。3枚目は消したスライド。 */
function slidesBytes(): Uint8Array {
  const doc = new Y.Doc()
  const ids = createDeck(doc, [
    { layout: 'title', slots: { title: [para('Deck title')] } },
    { layout: 'two_column', slots: { title: [para('Two')], body: [para('left side')], body2: [para('hidden right')] } },
    { layout: 'content', slots: { title: [para('deleted slide secret')] } },
  ])
  setLayout(doc, ids[1]!, 'content')
  deleteSlide(doc, ids[2]!)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

/** シート: 今の値は「now」。前に書いた「old secret」と、消したシート「Gone」の中身は出ない。 */
function sheetBytes(): { bytes: Uint8Array; sheetId: string } {
  const doc = new Y.Doc()
  const sheetId = addSheet(doc, 'Main', 3, 2)
  setInput(doc, sheetId, 0, 0, 'old secret')
  setInput(doc, sheetId, 0, 0, 'now')
  setInput(doc, sheetId, 1, 1, '=1+2')
  const gone = addSheet(doc, 'Gone', 2, 2)
  setInput(doc, gone, 0, 0, 'gone sheet secret')
  deleteSheet(doc, gone)
  expect(readBookView(doc).sheets.map((x) => x.name)).toEqual(['Main'])
  const bytes = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return { bytes, sheetId }
}

/** ページ: ソースは文字のまま（画面は中身のオリジンの枠にだけ渡す）。 */
function pageBytes(source: string, format = 'react'): Uint8Array {
  const doc = new Y.Doc()
  doc.getText('source').insert(0, source)
  doc.getMap('page').set('format', format)
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return update
}

describe('TC-8: earlier versions of boards, slides, sheets and pages', () => {
  test('a board version shows only live elements with the listed fields (no deleted element, no server marks)', async () => {
    const t = await fixture()
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'board' })
    const n = await t.version(id, boardBytes(), { format: 'yjs-update-v1;rules=2' })
    await seedShare(t.db, { artifactId: id, userId: t.cast.viewer, role: 'viewer', createdBy: t.cast.owner })
    const res = await t.request('GET', `/artifacts/${id}/versions/${n}`, t.cast.viewer)
    expect(res.status).toBe(200)
    const text = await res.text()
    const data = JSON.parse(text)
    expect(data.kind).toBe('board')
    expect(data.content.type).toBe('board')
    expect(data.content.elements.map((e: { id: string }) => e.id)).toEqual(['n1', 'n2'])
    for (const hidden of ['not public', 'deleted-secret', 'isDeleted', 'versionNonce', 'customData']) {
      expect(text).not.toContain(hidden)
    }
  })

  test('a slides version shows live slides and only the slots their layout shows', async () => {
    const t = await fixture()
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'slides' })
    const n = await t.version(id, slidesBytes())
    await seedShare(t.db, { artifactId: id, userId: t.cast.viewer, role: 'viewer', createdBy: t.cast.owner })
    const res = await t.request('GET', `/artifacts/${id}/versions/${n}`, t.cast.viewer)
    expect(res.status).toBe(200)
    const text = await res.text()
    const data = JSON.parse(text)
    expect(data.content.type).toBe('slides')
    expect(data.content.slides.map((x: { layout: string }) => x.layout)).toEqual(['title', 'content'])
    expect(text).toContain('left side')
    for (const hidden of ['hidden right', 'deleted slide secret', '"id"']) expect(text).not.toContain(hidden)
  })

  test('a sheet version shows today’s values only (no old value, no deleted sheet, no cell ids)', async () => {
    const t = await fixture()
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'sheet' })
    const { bytes, sheetId } = sheetBytes()
    const n = await t.version(id, bytes, { format: 'yjs-update-v1;rules=2;engine=ironcalc-0.9.1' })
    await seedShare(t.db, { artifactId: id, userId: t.cast.viewer, role: 'viewer', createdBy: t.cast.owner })
    const res = await t.request('GET', `/artifacts/${id}/versions/${n}`, t.cast.viewer)
    expect(res.status).toBe(200)
    const text = await res.text()
    const data = JSON.parse(text)
    expect(data.content.type).toBe('sheet')
    expect(data.content.book.sheets.map((x: { name: string }) => x.name)).toEqual(['Main'])
    expect(data.content.book.sheets[0].cells).toEqual([
      { row: 0, col: 0, input: "'now" },
      { row: 1, col: 1, input: '=1+2' },
    ])
    for (const hidden of ['old secret', 'gone sheet secret', 'Gone', sheetId, '"mark"'])
      expect(text).not.toContain(hidden)
  })

  test('TS-5: a sheet version shows its styles and column widths as they were then', async () => {
    const t = await fixture()
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'sheet' })
    const doc = new Y.Doc()
    const sheetId = addSheet(doc, 'Main', 3, 3)
    setInput(doc, sheetId, 0, 0, 'title')
    patchStyles(doc, sheetId, [{ row: 0, col: 0 }], { bold: true, fill: 'yellow' })
    patchStyles(doc, sheetId, [{ row: 2, col: 2 }], { color: 'red' })
    setColumnWidths(doc, sheetId, [{ col: 1, width: 240 }])
    const n = await t.version(id, Y.encodeStateAsUpdate(doc), { format: 'yjs-update-v1;rules=3;engine=ironcalc-0.9.1' })
    doc.destroy()
    await seedShare(t.db, { artifactId: id, userId: t.cast.viewer, role: 'viewer', createdBy: t.cast.owner })
    const res = await t.request('GET', `/artifacts/${id}/versions/${n}`, t.cast.viewer)
    expect(res.status).toBe(200)
    const sheet = (await res.json()).content.book.sheets[0]
    expect(sheet.styles).toEqual([
      { row: 0, col: 0, style: 'b;bg=yellow' },
      { row: 2, col: 2, style: 'fg=red' },
    ])
    expect(sheet.widths).toEqual([{ col: 1, width: 240 }])
  })

  test('a page version returns its format and source as text (the screen runs it only in the content origin frame)', async () => {
    const t = await fixture()
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'page' })
    const source = '<script>alert(1)</script><b>x</b>'
    const n = await t.version(id, pageBytes(source))
    await seedShare(t.db, { artifactId: id, userId: t.cast.viewer, role: 'viewer', createdBy: t.cast.owner })
    const res = await t.request('GET', `/artifacts/${id}/versions/${n}`, t.cast.viewer)
    expect(res.status).toBe(200)
    const data = await body(res)
    expect(data.content).toEqual({ type: 'page', format: 'react', source, skipped: 0 })
    expect(data.notice).toBe('unverified_user_content')
  })

  test('the same people as for documents: viewers and guests read; no role, a pinned share elsewhere, a key without read: refused', async () => {
    const t = await fixture()
    const cases = [
      { kind: 'board' as const, bytes: boardBytes() },
      { kind: 'slides' as const, bytes: slidesBytes() },
      { kind: 'sheet' as const, bytes: sheetBytes().bytes },
      { kind: 'page' as const, bytes: pageBytes('<p>page secret</p>', 'html') },
    ]
    for (const c of cases) {
      const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: c.kind })
      for (const [userId, role] of [
        [t.cast.viewer, 'viewer'],
        [t.cast.guestViewer, 'viewer'],
        [t.cast.editor, 'editor'],
      ] as const) {
        await seedShare(t.db, { artifactId: id, userId, role, createdBy: t.cast.owner })
      }
      const one = await t.version(id, c.bytes)
      const two = await t.version(id, c.bytes)
      // 版 one に固定した共有の人は、版 two を読めない（文書と同じ決まり）。
      await seedShare(t.db, {
        artifactId: id,
        userId: t.cast.member,
        role: 'viewer',
        createdBy: t.cast.owner,
        pinnedVersion: one,
      })
      for (const who of [t.cast.owner, t.cast.viewer, t.cast.guestViewer, t.cast.editor]) {
        expect([c.kind, who, (await t.request('GET', `/artifacts/${id}/versions/${two}`, who)).status]).toEqual([
          c.kind,
          who,
          200,
        ])
      }
      for (const who of [t.cast.outsider, t.cast.guestNoShare, t.cast.admin, t.cast.removed, t.cast.member]) {
        const res = await t.request('GET', `/artifacts/${id}/versions/${two}`, who)
        expect([c.kind, who, res.status]).toEqual([c.kind, who, 404])
        expect(await res.text()).not.toMatch(/secret|left side|now/)
      }
      const noRead = await t.apiKey(['comments:reply'], t.cast.owner)
      expect((await t.request('GET', `/artifacts/${id}/versions/${two}`, noRead)).status).toBe(403)
      const reader = await t.apiKey(['artifacts:read'], t.cast.viewer)
      expect((await t.request('GET', `/artifacts/${id}/versions/${two}`, reader)).status).toBe(200)
      // 閲覧の人は戻せない（部屋に届かない）。
      expect((await t.request('POST', `/artifacts/${id}/versions/${one}/restore`, t.cast.viewer)).status).toBe(403)
    }
    expect(t.roomCalls).toHaveLength(0)
  })
})
