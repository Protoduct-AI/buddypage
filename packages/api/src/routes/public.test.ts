// 公開リンク（routes/public.ts。T1-6a）のテスト。SPEC 10.2 の T1-6a の判定、9.1「公開リンクの決まり」、9.2。
// 土台は shares.fixture.test.ts。最後の describe は、本物のアプリ（app.ts の createApp）を通す。

import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { DOC_TEXT_FIELD } from '@app/shared'
import { addTab, assignIds, docModel, parseMarkdown, tabBody } from '@app/editor'
import { createDeck } from '@app/slides'
import { app as realApp } from '../app'
import { artifacts, orgs, shares } from '../db/schema'
import { seedArtifact, seedAttachment, seedLinkShare, seedVersion } from '../db/seed'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import { makeD1, makeEnv } from '../test/api-key-kit'
import { makeR2 } from '../test/harness'
import { generateLinkToken, INLINE_MEDIA_TYPES, readableContent } from './public'
import { HOUR, NOW, ORIGIN, SCREEN, type ShareFixture, shareFixture } from './shares.fixture.test'

/** 答えの JSON（テストでは形をゆるく読む）。 */
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

const UNAVAILABLE = { error: 'not_found', message: 'There is nothing at this address.' }
const bytesOf = (text: string) => new TextEncoder().encode(text)
/** 文書の答えの中身（T2a-2: 素の文字の版は、段落ごとの無害な木と、その見える文字）。 */
const docContent = (text: string) => ({
  type: 'text',
  text,
  blocks: text
    .split('\n')
    .map((line) =>
      line === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text: line }] },
    ),
})

/** 版 `versionNo` に添付を1つ付け、中身を R2 に置く。 */
async function attach(
  t: ShareFixture,
  artifactId: string,
  versionNo: number | null,
  text: string,
  mediaType = 'image/png',
) {
  const body = bytesOf(text)
  const contentHash = await sha256HexOfBytes(body)
  await seedAttachment(t.db, { artifactId, versionNo, contentHash, mediaType, sizeBytes: body.length })
  await t.r2.put(contentKey(contentHash), body)
  return contentHash
}

async function readText(t: ShareFixture, token: string) {
  const res = await t.visit(`/s/${token}`)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { content: { type: string; text: string } }
  return body.content.text
}

/** 本文も添付も、同じ「使えません」で断られる。 */
async function expectStopped(t: ShareFixture, token: string, hash: string) {
  const page = await t.visit(`/s/${token}`)
  expect(page.status).toBe(404)
  expect(await page.json()).toEqual(UNAVAILABLE)
  const file = await t.visit(`/s/${token}/attachments/${hash}`, {})
  expect(file.status).toBe(404)
  expect(await file.json()).toEqual(UNAVAILABLE)
}

// ---------------------------------------------------------------------------------------------
// 判定の芯: 版 A を共有 → 版 B まで編集 → 同じリンクでは A とその添付だけ
// ---------------------------------------------------------------------------------------------

describe('a link to version A keeps showing A after edits up to version B', () => {
  for (const how of ['number', 'current'] as const) {
    test(`pinned by ${how}`, async () => {
      const t = await shareFixture()
      // 種まきの題は ID そのものなので、題を付ける（答えに ID が無いことを確かめるため）。
      await t.db.update(artifacts).set({ title: 'Shared plan' }).where(eq(artifacts.id, t.cast.doc))
      await t.type(t.cast.doc, 'Version A text.')
      const a = await t.saveVersion(t.cast.doc)
      const hashA = await attach(t, t.cast.doc, a, 'image of A')
      const { token, shareId } = await t.link(t.cast.doc, { version: how === 'number' ? a : 'current' })
      const [row] = await t.db.select().from(shares).where(eq(shares.id, shareId))
      const pinned = row.pinnedVersion as number
      if (how === 'current') {
        // 「今の中身」は、新しい版として写して、その番号に固定する（中身は A と同じ）。
        expect(pinned).toBe(a + 1)
        await attach(t, t.cast.doc, pinned, 'image of A')
      }

      await t.type(t.cast.doc, ' Version B text.')
      const b = await t.saveVersion(t.cast.doc)
      const hashB = await attach(t, t.cast.doc, b, 'image of B')
      // まだ版になっていない編集も足す。
      await t.type(t.cast.doc, ' Not saved yet.')

      const res = await t.visit(`/s/${token}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, Loose>
      expect(body.content).toEqual(docContent('Version A text.'))
      expect(body.kind).toBe('doc')
      expect(body.title).toBe('Shared plan')
      expect(body.notice).toBe('unverified_user_content')
      // 文書の ID、版の番号、持ち主、R2 の鍵は出さない。
      const text = JSON.stringify(body)
      for (const secret of [t.cast.doc, t.cast.owner, 'sha256/', hashA]) expect(text).not.toContain(secret)
      expect(Object.keys(body).sort()).toEqual([
        'content',
        'contentOrigin',
        'expiresAt',
        'files',
        'filesExpireAt',
        'kind',
        'notice',
        'pageWidth',
        'savedAt',
        'title',
      ])

      const fileA = await t.visit(`/s/${token}/attachments/${hashA}`, {})
      expect(fileA.status).toBe(200)
      expect(await fileA.text()).toBe('image of A')
      const fileB = await t.visit(`/s/${token}/attachments/${hashB}`, {})
      expect(fileB.status).toBe(404)
      expect(await fileB.json()).toEqual(UNAVAILABLE)
    })
  }

  test('a "latest" link shows the newest saved version, never unsaved typing, and only its attachments', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'first')
    const { token } = await t.link(t.cast.doc) // 作るときに、今の中身を版にする
    expect(await readText(t, token)).toBe('first')
    const v1 = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0].currentVersion
    const hash1 = await attach(t, t.cast.doc, v1, 'one')
    await t.type(t.cast.doc, ' second')
    expect(await readText(t, token)).toBe('first') // まだ版になっていない
    const v2 = await t.saveVersion(t.cast.doc)
    const hash2 = await attach(t, t.cast.doc, v2, 'two')
    expect(await readText(t, token)).toBe('first second')
    expect((await t.visit(`/s/${token}/attachments/${hash2}`, {})).status).toBe(200)
    expect((await t.visit(`/s/${token}/attachments/${hash1}`, {})).status).toBe(404)
    // 下書き（どの版にも入っていない添付）も見えない。
    const draft = await attach(t, t.cast.doc, null, 'draft')
    expect((await t.visit(`/s/${token}/attachments/${draft}`, {})).status).toBe(404)
  })

  test('text deleted before the version was saved does not leak through the link', async () => {
    const t = await shareFixture()
    const harness = t.roomFor(t.cast.doc)
    const client = await harness.connect(t.cast.owner)
    client.text.insert(0, 'public SECRET-123 text')
    await harness.settle()
    client.text.delete(7, 'SECRET-123 '.length)
    await harness.settle()
    await harness.close(client)
    const { token } = await t.link(t.cast.doc, { version: 'current' })
    const res = await t.visit(`/s/${token}`)
    const raw = await res.text()
    expect(JSON.parse(raw).content.text).toBe('public text')
    expect(raw).not.toContain('SECRET')
  })

  test('another item’s attachment with the same link is refused', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'mine')
    const { token } = await t.link(t.cast.doc)
    const other = t.cast.trashed
    const hash = await attach(t, other, await seedVersion(t.db, { artifactId: other }), 'not yours')
    expect((await t.visit(`/s/${token}/attachments/${hash}`, {})).status).toBe(404)
  })
})

// ---------------------------------------------------------------------------------------------
// 止まる: 外部共有の停止、取り消し、期限切れ、ごみ箱（本文も添付も）
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// 題（直しの一覧の 11。SPEC 9.1「公開リンクの決まり」: 固定の版はその版を写したときの題、最新は今の題）
// ---------------------------------------------------------------------------------------------

describe('fix 11: the title a link shows', () => {
  const titleOf = async (t: ShareFixture, token: string) => {
    const res = await t.visit(`/s/${token}`)
    expect(res.status).toBe(200)
    return ((await res.json()) as { title: string | null }).title
  }
  /** 題を変える（この土台には題の経路が無いので、上のテストと同じく D1 に直に入れる。`metaRev` も進める）。 */
  const rename = async (t: ShareFixture, title: string) => {
    await t.db
      .update(artifacts)
      .set({ title, metaRev: (await t.metaRev(t.cast.doc)) + 1 })
      .where(eq(artifacts.id, t.cast.doc))
  }

  test('a link pinned to version A keeps the title of A after a rename; a latest link shows the new title', async () => {
    const t = await shareFixture()
    await rename(t, 'Plan A')
    await t.type(t.cast.doc, 'Version A text.')
    const a = await t.saveVersion(t.cast.doc)
    const pinned = await t.link(t.cast.doc, { version: a })
    const latest = await t.link(t.cast.doc)
    expect(await titleOf(t, pinned.token)).toBe('Plan A')
    expect(await titleOf(t, latest.token)).toBe('Plan A')

    await rename(t, 'Plan B (renamed later)')
    // 題を変えただけ（新しい版は無い）。固定のリンクは元の題、最新のリンクは今の題。
    expect(await titleOf(t, pinned.token)).toBe('Plan A')
    expect(await titleOf(t, latest.token)).toBe('Plan B (renamed later)')

    // 新しい版を写しても、固定のリンクは A の題のまま。最新のリンクは今の題。
    await t.type(t.cast.doc, ' Version B text.')
    await t.saveVersion(t.cast.doc)
    await rename(t, 'Plan C')
    expect(await titleOf(t, pinned.token)).toBe('Plan A')
    expect(await titleOf(t, latest.token)).toBe('Plan C')
  })

  test('a pinned version whose title was not recorded (NULL) shows no title, never the current one; a latest link shows the current title', async () => {
    const t = await shareFixture()
    await rename(t, 'Title when saved')
    const doc = new Y.Doc()
    doc.getText(DOC_TEXT_FIELD).insert(0, 'old version')
    const update = Y.encodeStateAsUpdate(doc)
    doc.destroy()
    const contentHash = await sha256HexOfBytes(update)
    await t.r2.put(contentKey(contentHash), update)
    const version = (title: string | null) =>
      seedVersion(t.db, {
        artifactId: t.cast.doc,
        contentHash,
        storageKey: contentKey(contentHash),
        contentFormat: 'yjs-update-v1;rules=1',
        title,
      })
    const pin = async (versionNo: number | null) =>
      (await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner, pinnedVersion: versionNo })).token
    // 題の列が空の版（移行 0003 の前に写した版、または写すときに入れ損ねた版）と、空の題を写した版。
    const unknown = await pin(await version(null))
    const blank = await pin(await version(''))
    const latest = await pin(null)
    await rename(t, 'Renamed later')

    expect(await titleOf(t, unknown)).toBeNull() // 今の題で代えない
    expect(await readText(t, unknown)).toBe('old version')
    expect(await titleOf(t, blank)).toBe('') // そのときの題（空）のまま
    expect(await titleOf(t, latest)).toBe('Renamed later')
  })

  test('the version list shows the title each version was saved with (null for rows from before migration 0003)', async () => {
    const t = await shareFixture()
    await rename(t, 'First title')
    await t.type(t.cast.doc, 'x')
    await t.saveVersion(t.cast.doc)
    await rename(t, 'Second title')
    await t.saveVersion(t.cast.doc)
    await seedVersion(t.db, { artifactId: t.cast.doc, title: null })
    const res = await t.request('GET', `/artifacts/${t.cast.doc}/versions`)
    expect(res.status).toBe(200)
    const page = (await res.json()) as { items: { versionNo: number; title: string | null }[] }
    expect(page.items.map((v) => [v.versionNo, v.title])).toEqual([
      [3, null],
      [2, 'Second title'],
      [1, 'First title'],
    ])
  })
})

describe('a stopped link returns neither the body nor attachments', () => {
  async function linked() {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'shared')
    const { token, shareId } = await t.link(t.cast.doc, { expiresAt: new Date(NOW + HOUR).toISOString() })
    const version = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0].currentVersion
    const hash = await attach(t, t.cast.doc, version, 'file')
    expect(await readText(t, token)).toBe('shared')
    expect((await t.visit(`/s/${token}/attachments/${hash}`, {})).status).toBe(200)
    return { t, token, shareId, hash }
  }

  test('external sharing off stops it; on again resumes the same link', async () => {
    const { t, token, hash } = await linked()
    await t.setExternalSharing(false)
    await expectStopped(t, token, hash)
    await t.setExternalSharing(true)
    expect(await readText(t, token)).toBe('shared')
    expect((await t.visit(`/s/${token}/attachments/${hash}`, {})).status).toBe(200)
  })

  test('revoking stops it at once', async () => {
    const { t, token, shareId, hash } = await linked()
    expect((await t.request('DELETE', `/shares/${shareId}`)).status).toBe(200)
    await expectStopped(t, token, hash)
  })

  test('expiry stops it (the clock is moved, nothing waits)', async () => {
    const { t, token, hash } = await linked()
    t.clock.now = NOW + HOUR - 1
    expect(await readText(t, token)).toBe('shared')
    t.clock.now = NOW + HOUR
    await expectStopped(t, token, hash)
  })

  test('the trash stops it', async () => {
    const { t, token, hash } = await linked()
    await t.db.update(artifacts).set({ deletedAt: NOW, deletedBy: t.cast.owner }).where(eq(artifacts.id, t.cast.doc))
    await expectStopped(t, token, hash)
  })

  test('an unknown, malformed or overlong token gets the same answer as a stopped one', async () => {
    const { t, hash } = await linked()
    for (const token of [generateLinkToken(), 'short', 'x'.repeat(43), 'y'.repeat(500), '%00']) {
      await expectStopped(t, token, hash)
    }
    // 添付の鍵の形が違うものも、同じ答え。
    const { token } = await t.link(t.cast.doc)
    const bad = await t.visit(`/s/${token}/attachments/${hash.toUpperCase()}`, {})
    expect(bad.status).toBe(404)
    expect(await bad.json()).toEqual(UNAVAILABLE)
  })
})

// ---------------------------------------------------------------------------------------------
// 公開リンクの人は、部屋・コメント・版の履歴に届かない
// ---------------------------------------------------------------------------------------------

describe('a link visitor cannot reach the room, comments or version history', () => {
  test('other paths under the link are only the screen, never data', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    for (const path of ['versions', 'versions/1', 'threads', 'comments', 'events', 'room', 'room-ticket', 'shares']) {
      const res = await t.visit(`/s/${token}/${path}`)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(SCREEN)
    }
    // ほかの版を指す書き方も、データにはならない。
    expect(await (await t.visit(`/s/${token}?version=1`)).json()).toMatchObject({ content: { text: 'x' } })
  })

  test('the token is not a credential for the API (real app: the login gate refuses it)', async () => {
    const { app, env, token, artifactId } = await realFixture()
    for (const [method, path] of [
      ['GET', `/api/artifacts/${artifactId}/versions`],
      ['GET', `/api/artifacts/${artifactId}/threads`],
      ['GET', `/api/artifacts/${artifactId}/events`],
      ['POST', `/api/artifacts/${artifactId}/room-ticket`],
      ['GET', `/api/artifacts/${artifactId}`],
    ] as const) {
      for (const headers of [
        { Authorization: `Bearer ${token}` },
        { Cookie: `token=${token}` },
        {} as Record<string, string>,
      ]) {
        const res = await app.request(
          `${ORIGIN}${path}?token=${token}`,
          { method, headers: { Origin: ORIGIN, ...headers } },
          env,
        )
        expect([401, 503]).toContain(res.status)
      }
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 答えの安全（覚えさせない、種類、画面との分け方）
// ---------------------------------------------------------------------------------------------

describe('response safety', () => {
  test('the content answer is not cached, not indexed, varies by Accept, and has the app security headers', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    const res = await t.visit(`/s/${token}`)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive')
    expect(res.headers.get('Vary')).toContain('Accept')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'")
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('X-Frame-Options')).toBe('DENY')
    const stopped = await t.visit(`/s/${generateLinkToken()}`)
    expect(stopped.headers.get('Cache-Control')).toBe('no-store')
  })

  test('a browser opening the link gets the screen (also not cached); only Accept: application/json gets data', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    for (const accept of ['text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', '*/*', '']) {
      const res = await t.visit(`/s/${token}`, accept === '' ? {} : { Accept: accept })
      expect(await res.text()).toBe(SCREEN)
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    }
    expect(t.publicRate.keys).toEqual([]) // 画面は、回数に数えない
  })

  test('only images and videos are shown inline; anything else is a download as octet-stream', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    const version = (await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc)))[0].currentVersion
    for (const mediaType of ['image/png', 'video/mp4', 'image/svg+xml', 'text/html', 'application/javascript']) {
      const hash = await attach(t, t.cast.doc, version, `<script>alert(1)</script>${mediaType}`, mediaType)
      const res = await t.visit(`/s/${token}/attachments/${hash}`, {})
      expect(res.status).toBe(200)
      const inline = INLINE_MEDIA_TYPES.has(mediaType)
      expect(res.headers.get('Content-Type')).toBe(inline ? mediaType : 'application/octet-stream')
      expect(res.headers.get('Content-Disposition')).toBe(inline ? 'inline' : 'attachment')
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
      expect(res.headers.get('Cache-Control')).toBe('no-store')
    }
    expect(INLINE_MEDIA_TYPES.has('image/svg+xml')).toBe(false)
  })

  test('content that does not match its hash, or is missing, is not served (503)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    const [version] = await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc))
    const key = [...t.r2.store.keys()].find((k) => k.startsWith('sha256/')) as string
    // 読める形の、別の中身に置き換える（ハッシュの確かめが無いと、そのまま見えてしまう）。
    const other = new Y.Doc()
    other.getText(DOC_TEXT_FIELD).insert(0, 'swapped content')
    t.r2.store.set(key, { ...(t.r2.store.get(key) as Loose), body: Y.encodeStateAsUpdate(other) })
    const swapped = await t.visit(`/s/${token}`)
    expect(swapped.status).toBe(503)
    expect(await swapped.text()).not.toContain('swapped')
    t.r2.store.delete(key)
    expect((await t.visit(`/s/${token}`)).status).toBe(503)
    expect(version.currentVersion).toBeGreaterThan(0)
  })

  test('a board link shows an empty board (stage 1 boards hold nothing)', async () => {
    const doc = new Y.Doc()
    doc.getText(DOC_TEXT_FIELD).insert(0, 'hello')
    const update = Y.encodeStateAsUpdate(doc)
    expect(readableContent('doc', 'yjs-update-v1;rules=1', update)).toEqual(docContent('hello'))
    expect(readableContent('board', 'yjs-update-v1;rules=1', update)).toEqual({ type: 'board', elements: [] })
    expect(() => readableContent('doc', 'markdown-v1', update)).toThrow()
    // ページ（TP-4）: 形とソースを文字のまま（無害にしない。画面は中身のオリジンの枠にだけ渡す）。形が無ければ html。
    expect(readableContent('page', 'yjs-update-v1', update)).toEqual({ type: 'page', format: 'html', source: '' })
    const page = new Y.Doc()
    page.getText('source').insert(0, '<script>alert(1)</script><b>x</b>')
    page.getMap('page').set('format', 'react')
    expect(readableContent('page', 'yjs-update-v1;rules=2', Y.encodeStateAsUpdate(page))).toEqual({
      type: 'page',
      format: 'react',
      source: '<script>alert(1)</script><b>x</b>',
    })
    // シートは TS-4 から中身を出す（シートの無い文書は、空のブック）。知らない種類は読めない。
    expect(readableContent('sheet', 'yjs-update-v1', update)).toEqual({
      type: 'sheet',
      book: { timezone: 'Asia/Tokyo', sheets: [] },
    })
    expect(() => readableContent('folder', 'yjs-update-v1', update)).toThrow()
  })
})

// ---------------------------------------------------------------------------------------------
// 印と回数の制限
// ---------------------------------------------------------------------------------------------

describe('public sheet content (TS-4)', () => {
  test('values only: no cell ids or fingerprints, and a marked formula is sent as text', async () => {
    const { addSheet, setInput, readBookView, readA1Book, setCrashMarks, crashMarkKey } = await import('@app/sheet')
    const doc = new Y.Doc()
    const sheetId = addSheet(doc, 'S', 3, 2)
    setInput(doc, sheetId, 0, 0, '¥1,000')
    setInput(doc, sheetId, 0, 1, '=A1*2')
    setInput(doc, sheetId, 1, 0, '=SUM(A:A)')
    const sv = readBookView(doc).byId.get(sheetId)!
    const marked = readA1Book(doc).sheets[0].cells.find((c) => c.row === 1)!
    setCrashMarks(doc, [
      [crashMarkKey(sheetId, sv.rows.live[1], sv.cols.live[0]), { mark: marked.mark!, by: 'server', at: 1 }],
    ])
    const content = readableContent('sheet', 'yjs-update-v1;rules=2;engine=ironcalc-0.9.1', Y.encodeStateAsUpdate(doc))
    expect(content).toEqual({
      type: 'sheet',
      book: {
        timezone: 'Asia/Tokyo',
        sheets: [
          {
            name: 'S',
            rows: 3,
            cols: 2,
            cells: [
              { row: 0, col: 0, input: '1000', numFmt: { kind: 'currency', decimals: 0 } },
              { row: 0, col: 1, input: '=A1*2' },
              { row: 1, col: 0, input: "'=SUM(A$1:A$3)", blocked: true },
            ],
          },
        ],
      },
    })
    const text = JSON.stringify(content)
    expect(text).not.toContain(sheetId)
    expect(text).not.toContain('"mark"')
  })
})

describe('tokens and rate limits', () => {
  test('a token is 256 random bits in base64url (43 characters), never repeated', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const token = generateLinkToken()
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
      seen.add(token)
    }
    expect(seen.size).toBe(200)
  })

  test('the link is looked up by the hash of the token (no comparison of raw tokens)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    const [row] = await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytesOf(token))), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    expect(row.linkTokenHash).toBe(digest)
    // 同じ長さで1文字だけ違う印は、ふつうに「使えません」。
    const near = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`
    expect((await t.visit(`/s/${near}`)).status).toBe(404)
  })

  test('RL_PUBLIC is counted per client address; refused → 429, missing or broken → 503', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    await t.visit(`/s/${token}`, { Accept: 'application/json', 'CF-Connecting-IP': '203.0.113.9' })
    expect(t.publicRate.keys).toEqual(['public:203.0.113.9'])
    t.publicRate.allowed = false
    const limited = await t.visit(`/s/${token}`)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    expect((await t.visit(`/s/${token}/attachments/${'0'.repeat(64)}`, {})).status).toBe(429)
    t.publicRate.allowed = true
    t.publicRate.broken = true
    expect((await t.visit(`/s/${token}`)).status).toBe(503)
    t.publicRate.broken = false
    t.publicRate.missing = true
    expect((await t.visit(`/s/${token}`)).status).toBe(503)
    expect((await t.visit(`/s/${token}/attachments/${'0'.repeat(64)}`, {})).status).toBe(503)
  })
})

// ---------------------------------------------------------------------------------------------
// 本物のアプリ（app.ts）を通す
// ---------------------------------------------------------------------------------------------

async function realFixture(o: { editorMarkdown?: (cast: Record<string, string>) => string } = {}) {
  const d1 = makeD1()
  const r2 = makeR2()
  const db = d1.db
  const { seedCast } = await import('../db/seed')
  const cast = await seedCast(db, { now: Date.now() })
  const doc = new Y.Doc()
  if (o.editorMarkdown) {
    // エディターの形の版（T2b-7: メンションの入った文書）。
    const tab = addTab(doc, '')
    docModel.insert(tabBody(doc, tab), 0, assignIds(parseMarkdown(o.editorMarkdown(cast as never))))
  } else doc.getText(DOC_TEXT_FIELD).insert(0, 'from the real app')
  const update = Y.encodeStateAsUpdate(doc)
  const contentHash = await sha256HexOfBytes(update)
  await r2.put(contentKey(contentHash), update)
  const versionNo = await seedVersion(db, {
    artifactId: cast.doc,
    contentHash,
    storageKey: contentKey(contentHash),
    contentFormat: o.editorMarkdown ? 'yjs-update-v1;rules=2' : 'yjs-update-v1;rules=1',
  })
  const token = generateLinkToken()
  await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner, token, pinnedVersion: versionNo })
  const env = makeEnv(d1, {
    FILES: r2,
    WRITE_FREEZE: '0',
    RL_PUBLIC: { limit: async () => ({ success: true }) },
  })
  return { app: realApp, env, token, artifactId: cast.doc, cast }
}

describe('T2b-7（SPEC v08 X18）: 公開の答えに、メンションの人の ID も名前も入れない（固定の版でも）', () => {
  test('メンションのある文書の公開の答えに、利用者の ID の形の文字が1つも無い。日付は出る', async () => {
    const { app, env, token, cast } = await realFixture({
      editorMarkdown: (c) => `担当 @[x](person:${c.editor}) と @[y](person:${c.viewer})、締切 @[d](date:2026-12-01)`,
    })
    const res = await app.request(`${ORIGIN}/s/${token}`, { headers: { Accept: 'application/json' } }, env)
    expect(res.status).toBe(200)
    const text = await res.text()
    for (const id of Object.values(cast as unknown as Record<string, string>)) {
      if (id !== (cast as unknown as Record<string, string>).doc) expect(text).not.toContain(id)
    }
    expect(text).not.toContain('person')
    expect(text).toContain('"type":"mention"')
    expect(text).toContain('2026-12-01')
  })
})

describe('T2b-8: the new form through the real app (app.ts)', () => {
  test('/s (the page for /s#<token>) is the screen with the safety headers; /s/~/content answers with the header only', async () => {
    const { app, env, token } = await realFixture()
    const page = await app.request(`${ORIGIN}/s`, { headers: { Accept: 'text/html' } }, env)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<div id="root">')
    expect(page.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(page.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    const res = await app.request(`${ORIGIN}/s/~/content`, { headers: { 'X-Link-Token': token } }, env)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(((await res.json()) as Loose).content).toEqual(docContent('from the real app'))
    // ヘッダーが無ければ、道に印を入れても答えない（`~` の下は、印を道から読まない）。
    const noHeader = await app.request(`${ORIGIN}/s/~/content`, { headers: { Accept: 'application/json' } }, env)
    expect(noHeader.status).toBe(404)
    const pathy = await app.request(`${ORIGIN}/s/~/${token}`, { headers: { Accept: 'application/json' } }, env)
    expect(pathy.status).toBe(404)
  })
})

describe('through the real app (app.ts)', () => {
  test('the link answers data before the login gate, and a browser still gets the screen', async () => {
    const { app, env, token } = await realFixture()
    const res = await app.request(`${ORIGIN}/s/${token}`, { headers: { Accept: 'application/json' } }, env)
    expect(res.status).toBe(200)
    expect(((await res.json()) as Loose).content).toEqual(docContent('from the real app'))
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    const page = await app.request(`${ORIGIN}/s/${token}`, { headers: { Accept: 'text/html' } }, env)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<div id="root">')
    expect(page.headers.get('Cache-Control')).toBe('no-store')
    const unknown = await app.request(
      `${ORIGIN}/s/${generateLinkToken()}`,
      { headers: { Accept: 'application/json' } },
      env,
    )
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toEqual(UNAVAILABLE)
  })
})

describe('page links (TP-4)', () => {
  test('a page link returns its format and source as text, and the team name for the banner', async () => {
    const t = await shareFixture()
    const page = await seedArtifact(t.db, {
      orgId: t.cast.orgId,
      ownerId: t.cast.owner,
      kind: 'page',
      title: 'Demo page',
    })
    const { token } = await t.link(page, { version: 'current' })
    const res = await t.visit(`/s/${token}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Loose
    expect(body.kind).toBe('page')
    expect(body.content).toEqual({ type: 'page', format: 'html', source: '' })
    expect(body.notice).toBe('unverified_user_content')
    const [row] = await t.db.select().from(artifacts).where(eq(artifacts.id, page))
    const [org] = await t.db.select().from(orgs).where(eq(orgs.id, row.orgId))
    expect(body.orgName).toBe(org.name)
    expect(body).not.toHaveProperty('pageWidth')

    // 人ごとの組織（personal）は、名前が人の名前になりうるので出さない。
    await t.db.update(orgs).set({ kind: 'personal', personalOwnerId: t.cast.owner }).where(eq(orgs.id, row.orgId))
    const again = (await (await t.visit(`/s/${token}`)).json()) as Loose
    expect(again.orgName).toBeNull()
  })
})

describe('slide decks with HTML slides (TG-5)', () => {
  test('a deck with an HTML slide carries the team name for the banner; a deck of layouts only does not', async () => {
    const t = await shareFixture()
    const deck = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'slides', title: 'Deck' })
    const pinned = async (slides: Parameters<typeof createDeck>[1]) => {
      const doc = new Y.Doc()
      createDeck(doc, slides)
      const update = Y.encodeStateAsUpdate(doc)
      doc.destroy()
      const contentHash = await sha256HexOfBytes(update)
      await t.r2.put(contentKey(contentHash), update)
      const versionNo = await seedVersion(t.db, {
        artifactId: deck,
        contentHash,
        storageKey: contentKey(contentHash),
        contentFormat: 'yjs-update-v1;rules=4',
      })
      return (await seedLinkShare(t.db, { artifactId: deck, createdBy: t.cast.owner, pinnedVersion: versionNo })).token
    }
    const [row] = await t.db.select().from(artifacts).where(eq(artifacts.id, deck))
    const [org] = await t.db.select().from(orgs).where(eq(orgs.id, row.orgId))

    const withHtml = (await (
      await t.visit(
        `/s/${await pinned([
          { layout: 'title', slots: { title: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] } },
          { layout: 'html', html: '<h1>B</h1>' },
        ])}`,
      )
    ).json()) as Loose
    expect(withHtml.kind).toBe('slides')
    expect(withHtml.content.slides[1]).toMatchObject({ layout: 'html', html: '<h1>B</h1>', title: 'B' })
    expect(withHtml.orgName).toBe(org.name)

    const plain = (await (
      await t.visit(
        `/s/${await pinned([{ layout: 'title', slots: { title: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] } }])}`,
      )
    ).json()) as Loose
    expect(plain).not.toHaveProperty('orgName')
  })
})
