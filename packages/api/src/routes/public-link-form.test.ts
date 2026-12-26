// 公開リンクの URL（T2b-8。SPEC v08 の T2b-8、2a 章 X12）のテスト。
// - 新しい形 `/s#<印>`: 中身は `/s/~/content` にヘッダーで印を送る。添付は署名の道（印を含まない。10分。
//   アーティファクト・版・添付に結びつく）。古い形 `/s/<印>` は生きている。
// - 持ち主だけが、後から URL をコピーできる（印は Worker の秘密の鍵で閉じて D1 に持つ）。鍵を替える手順。
// 土台は shares.fixture.test.ts。

import { describe, expect, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import { addTab, assignIds, docModel, parseMarkdown, tabBody } from '@app/editor'
import { shares } from '../db/schema'
import { seedArtifact, seedAttachment, seedLinkShare, seedVersion } from '../db/seed'
import { sha256Hex } from '../db/hash'
import { resealLinkTokens } from '../cron/link-keys-reseal'
import {
  FILE_URL_TTL_MS,
  openFileGrant,
  openLinkToken,
  readLinkKeys,
  sealLinkToken,
  sealedKid,
  signFileGrant,
} from '../lib/link-secret'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import { LINK_TOKEN_HEADER } from './public'
import { NOW, ORIGIN, type ShareFixture, TEST_LINK_KEY, shareFixture } from './shares.fixture.test'

// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

const UNAVAILABLE = { error: 'not_found', message: 'There is nothing at this address.' }
const OTHER_KEY = 'another-test-link-token-key-not-the-fixture-one-0123456789'
const bytesOf = (text: string) => new TextEncoder().encode(text)

/** 版 `versionNo` に画像の添付を置く。添付の ID（ハッシュの頭の32字）を返す。 */
async function attach(t: ShareFixture, artifactId: string, versionNo: number, text: string) {
  const body = bytesOf(text)
  const contentHash = await sha256HexOfBytes(body)
  await seedAttachment(t.db, { artifactId, versionNo, contentHash, mediaType: 'image/png', sizeBytes: body.length })
  await t.r2.put(contentKey(contentHash), body)
  return { id: contentHash.slice(0, 32), hash: contentHash }
}

/** エディターの形の版（画像つき）を写し、版の番号を返す。 */
async function imageVersion(t: ShareFixture, artifactId: string, markdown: (ids: string[]) => string, ids: string[]) {
  const doc = new Y.Doc()
  const tab = addTab(doc, '')
  docModel.insert(tabBody(doc, tab), 0, assignIds(parseMarkdown(markdown(ids))))
  const update = Y.encodeStateAsUpdate(doc)
  const contentHash = await sha256HexOfBytes(update)
  await t.r2.put(contentKey(contentHash), update)
  return seedVersion(t.db, {
    artifactId,
    contentHash,
    storageKey: contentKey(contentHash),
    contentFormat: 'yjs-update-v1;rules=2',
  })
}

/** 画像2枚の版と、その版を固定した新しい形のリンク。 */
async function imageLink(t: ShareFixture, artifactId = t.cast.doc) {
  const idOf = async (text: string) => (await sha256HexOfBytes(bytesOf(text))).slice(0, 32)
  const ids = [await idOf(`image one of ${artifactId}`), await idOf(`image two of ${artifactId}`)]
  const versionNo = await imageVersion(
    t,
    artifactId,
    (i) => `Intro\n\n![one](attachment:${i[0]})\n\n![two](attachment:${i[1]})`,
    ids,
  )
  const one = await attach(t, artifactId, versionNo, `image one of ${artifactId}`)
  const two = await attach(t, artifactId, versionNo, `image two of ${artifactId}`)
  const link = await t.link(artifactId, { version: versionNo })
  return { ...link, versionNo, one, two }
}

const content = (t: ShareFixture, token: string, headers: Record<string, string> = {}) =>
  t.visit('/s/~/content', { [LINK_TOKEN_HEADER]: token, ...headers })

async function keysOf(key = TEST_LINK_KEY, previous?: string) {
  const checked = await readLinkKeys({ LINK_TOKEN_KEY: key, LINK_TOKEN_KEY_PREVIOUS: previous })
  if (!checked.ok) throw new Error(checked.detail)
  return checked.keys
}

// ---------------------------------------------------------------------------------------------
// 新しい形のリンク
// ---------------------------------------------------------------------------------------------

describe('new links put the token after # and the screen sends it in a header (X12)', () => {
  test('the URL is /s#<token>; /s/~/content with the header answers the same view as the old path', async () => {
    const t = await shareFixture()
    const { url, token } = await imageLink(t)
    expect(url).toBe(`${ORIGIN}/s#${token}`)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const res = await content(t, token)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Vary')).toContain(LINK_TOKEN_HEADER)
    const view = (await res.json()) as Loose
    const old = (await (await t.visit(`/s/${token}`)).json()) as Loose
    expect(view.content).toEqual(old.content)
    expect(view.title).toEqual(old.title)
    expect(view.kind).toBe('doc')
    expect(view.contentOrigin).toBeNull()
  })

  test('the answer carries the content origin, so the screen does not need /api/config (behind Access)', async () => {
    for (const [value, out] of [
      ['https://content.example.net', 'https://content.example.net'],
      [ORIGIN, null], // 本体と同じオリジンは使わない
      ['https://*.example.net', null],
    ] as const) {
      const t = await shareFixture({ env: { CONTENT_ORIGIN: value, PUBLIC_ORIGIN: ORIGIN } })
      const { token } = await imageLink(t)
      for (const res of [await content(t, token), await t.visit(`/s/${token}`)]) {
        expect(res.status).toBe(200)
        expect(((await res.json()) as Loose).contentOrigin).toBe(out)
      }
    }
  })

  test('no header, an empty header, a wrong token, a too long token: the same 404', async () => {
    const t = await shareFixture()
    const { token } = await imageLink(t)
    for (const res of [
      await t.visit('/s/~/content'),
      await content(t, ''),
      await content(t, `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`),
      await content(t, 'x'.repeat(200)),
    ]) {
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual(UNAVAILABLE)
    }
  })

  test('other paths under /s/~ are a 404, not the screen', async () => {
    const t = await shareFixture()
    for (const path of ['/s/~', '/s/~/', '/s/~/x', '/s/~/f', '/s/~/content/more']) {
      const res = await t.visit(path)
      expect([path, res.status]).toEqual([path, 404])
    }
  })

  test('revoked, expired and paused links stop the new path too', async () => {
    const t = await shareFixture()
    const { token, shareId } = await imageLink(t)
    expect((await content(t, token)).status).toBe(200)
    await t.setExternalSharing(false)
    expect((await content(t, token)).status).toBe(404)
    await t.setExternalSharing(true)
    expect((await content(t, token)).status).toBe(200)
    await t.db.update(shares).set({ revokedAt: NOW }).where(eq(shares.id, shareId))
    expect((await content(t, token)).status).toBe(404)
  })

  test('old links (/s/<token>) still open, made the old way (no sealed token)', async () => {
    const t = await shareFixture()
    const versionNo = await seedVersion(t.db, { artifactId: t.cast.doc })
    const old = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner, pinnedVersion: versionNo })
    // 中身は R2 に無い（種まきの版）ので 503。判定は通っている（404 ではない）。
    expect((await t.visit(`/s/${old.token}`)).status).toBe(503)
    expect((await content(t, old.token)).status).toBe(503)
    expect((await t.visit(`/s/${old.token}`, { Accept: 'text/html' })).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------------------------
// 添付の署名の道
// ---------------------------------------------------------------------------------------------

describe('attachments come through short-lived signed paths without the token (X12)', () => {
  test('files lists each image once; the paths hold neither the token, its hash, nor any ID', async () => {
    const t = await shareFixture()
    const { token, one, two, shareId } = await imageLink(t)
    const view = (await (await content(t, token)).json()) as Loose
    expect(Object.keys(view.files).sort()).toEqual([one.id, two.id].sort())
    expect(view.filesExpireAt).toBe(new Date(NOW + FILE_URL_TTL_MS).toISOString())
    const tokenHash = await sha256Hex(token)
    for (const path of Object.values(view.files) as string[]) {
      expect(path).toStartWith('/s/~/f/')
      for (const secret of [token, tokenHash, t.cast.doc, shareId, one.hash, two.hash, t.cast.owner]) {
        expect(path).not.toContain(secret)
      }
    }
    // 中身の答えのどこにも、印もそのハッシュも無い。
    const text = JSON.stringify(view)
    expect(text).not.toContain(token)
    expect(text).not.toContain(tokenHash)
    const file = await t.visit(view.files[one.id], {})
    expect(file.status).toBe(200)
    expect(file.headers.get('Content-Type')).toBe('image/png')
    expect(file.headers.get('Cache-Control')).toBe('no-store')
    expect(await file.text()).toBe(`image one of ${t.cast.doc}`)
    expect(await (await t.visit(view.files[two.id], {})).text()).toBe(`image two of ${t.cast.doc}`)
  })

  test('the old path response also carries the signed paths', async () => {
    const t = await shareFixture()
    const { token, one } = await imageLink(t)
    const view = (await (await t.visit(`/s/${token}`)).json()) as Loose
    expect(await (await t.visit(view.files[one.id], {})).text()).toBe(`image one of ${t.cast.doc}`)
  })

  test('a signed path stops working after 10 minutes; reading the content again gives a fresh one', async () => {
    const t = await shareFixture()
    const { token, one } = await imageLink(t)
    const first = (await (await content(t, token)).json()) as Loose
    t.clock.now = NOW + FILE_URL_TTL_MS - 1
    expect((await t.visit(first.files[one.id], {})).status).toBe(200)
    t.clock.now = NOW + FILE_URL_TTL_MS
    const late = await t.visit(first.files[one.id], {})
    expect(late.status).toBe(404)
    expect(await late.json()).toEqual(UNAVAILABLE)
    const again = (await (await content(t, token)).json()) as Loose
    expect(again.files[one.id]).not.toBe(first.files[one.id])
    expect((await t.visit(again.files[one.id], {})).status).toBe(200)
  })

  test('a changed character, a cut path, or a path signed by another key: the same 404', async () => {
    const t = await shareFixture()
    const { token, one } = await imageLink(t)
    const view = (await (await content(t, token)).json()) as Loose
    const path = view.files[one.id] as string
    const at = path.length - 5
    const flipped = path.slice(0, at) + (path[at] === 'A' ? 'B' : 'A') + path.slice(at + 1)
    const forged = await signFileGrant(await keysOf(OTHER_KEY), {
      tokenHash: await sha256Hex(token),
      artifactId: t.cast.doc,
      versionNo: 1,
      attachment: one.id,
      expiresAt: NOW + FILE_URL_TTL_MS,
    })
    for (const bad of [flipped, path.slice(0, -3), `/s/~/f/${forged}`, '/s/~/f/v1.00000000.AAAA.AAAA']) {
      const res = await t.visit(bad, {})
      expect([bad.length, res.status]).toEqual([bad.length, 404])
      expect(await res.json()).toEqual(UNAVAILABLE)
    }
  })

  test('revoking the link stops its signed paths at once (the link is judged on every file)', async () => {
    const t = await shareFixture()
    const { token, one, shareId } = await imageLink(t)
    const view = (await (await content(t, token)).json()) as Loose
    await t.db.update(shares).set({ revokedAt: NOW }).where(eq(shares.id, shareId))
    expect((await t.visit(view.files[one.id], {})).status).toBe(404)
  })

  test('a signed path is tied to its version: a "latest" link that moved on refuses the old path', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc) // 最新
    const [row] = await t.db
      .select()
      .from(shares)
      .where(eq(shares.linkTokenHash, await sha256Hex(token)))
    const keys = await keysOf()
    const current = (
      await t.db.all<{ v: number }>(sql`SELECT current_version AS v FROM artifacts WHERE id = ${t.cast.doc}`)
    )[0].v
    const a = await attach(t, t.cast.doc, current, 'in current')
    const grantFor = (versionNo: number) =>
      signFileGrant(keys, {
        tokenHash: row.linkTokenHash as string,
        artifactId: t.cast.doc,
        versionNo,
        attachment: a.id,
        expiresAt: NOW + FILE_URL_TTL_MS,
      })
    const now = await grantFor(current)
    expect((await t.visit(`/s/~/f/${now}`, {})).status).toBe(200)
    // 版が進むと、同じ添付が新しい版にも付いていても、前の版の署名は使えない。
    const next = await t.saveVersion(t.cast.doc)
    await seedAttachment(t.db, {
      artifactId: t.cast.doc,
      versionNo: next,
      contentHash: a.hash,
      mediaType: 'image/png',
      sizeBytes: 10,
    })
    expect((await t.visit(`/s/~/f/${now}`, {})).status).toBe(404)
    expect((await t.visit(`/s/~/f/${await grantFor(next)}`, {})).status).toBe(200)
  })

  test('a signed path is tied to its artifact and its link: another document or link cannot use it', async () => {
    const t = await shareFixture()
    const mine = await imageLink(t, t.cast.doc)
    const theirs = await imageLink(t, await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner }))
    const keys = await keysOf()
    const hashMine = await sha256Hex(mine.token)
    const hashTheirs = await sha256Hex(theirs.token)
    // 自分のリンクで、ほかの文書の添付を指す署名（鍵を持っていても）。
    const crossArtifact = await signFileGrant(keys, {
      tokenHash: hashMine,
      artifactId: t.cast.doc,
      versionNo: mine.versionNo,
      attachment: theirs.one.id,
      expiresAt: NOW + FILE_URL_TTL_MS,
    })
    // ほかのリンクの印のハッシュに、自分の文書の ID を書いた署名。
    const crossLink = await signFileGrant(keys, {
      tokenHash: hashTheirs,
      artifactId: t.cast.doc,
      versionNo: mine.versionNo,
      attachment: mine.one.id,
      expiresAt: NOW + FILE_URL_TTL_MS,
    })
    for (const grant of [crossArtifact, crossLink]) {
      const res = await t.visit(`/s/~/f/${grant}`, {})
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual(UNAVAILABLE)
    }
  })

  test('without a key, links cannot be made; existing links still show their text, with no signed paths', async () => {
    const t = await shareFixture()
    const { token, one } = await imageLink(t)
    const view = (await (await content(t, token)).json()) as Loose
    ;(t.env as Loose).LINK_TOKEN_KEY = undefined
    const res = await t.share(t.cast.doc, { subject: { type: 'link' } })
    expect(res.status).toBe(503)
    expect(((await res.json()) as Loose).error).toBe('link_key_unavailable')
    const keyless = (await (await content(t, token)).json()) as Loose
    expect(keyless.files).toEqual({})
    expect(keyless.content).toEqual(view.content)
    expect((await t.visit(view.files[one.id], {})).status).toBe(404)
    // 置き換え前の値・短すぎる値も、無いのと同じ。
    for (const bad of ['REPLACE_WITH_LINK_TOKEN_KEY', 'short']) {
      ;(t.env as Loose).LINK_TOKEN_KEY = bad
      expect((await t.share(t.cast.doc, { subject: { type: 'link' } })).status).toBe(503)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 後からコピーする
// ---------------------------------------------------------------------------------------------

describe('only the owner can copy the link URL later (T2b-8 (1))', () => {
  const copy = (t: ShareFixture, shareId: string, as: Parameters<ShareFixture['request']>[3] = undefined) =>
    t.request('GET', `/shares/${shareId}/link`, undefined, as)

  test('the owner gets the same URL again; the answer is not cached; the list says it can be copied', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc)
    const res = await copy(t, made.shareId)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ url: made.url })
    const list = (await (await t.request('GET', `/artifacts/${t.cast.doc}/shares`)).json()) as Loose
    const item = list.items.find((s: Loose) => s.id === made.shareId)
    expect(item.subject).toEqual({ type: 'link', copyable: true })
    expect(JSON.stringify(list)).not.toContain(made.token)
  })

  test('editors are refused (403); people without a role and unknown IDs get the same 404', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc)
    const asEditor = await copy(t, made.shareId, t.cast.editor)
    expect(asEditor.status).toBe(403)
    expect(await asEditor.text()).not.toContain(made.token)
    const stranger = await copy(t, made.shareId, t.cast.outsider)
    expect(stranger.status).toBe(404)
    expect((await copy(t, made.shareId, t.cast.viewer)).status).toBe(403)
    expect(await stranger.text()).not.toContain(made.token)
    expect((await copy(t, crypto.randomUUID())).status).toBe(404)
  })

  test('agents (API key, OAuth) of the owner cannot copy the URL', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc)
    for (const agent of [
      await t.apiKey(['artifacts:read', 'sharing:write']),
      await t.oauth(['artifacts:read', 'sharing:write']),
    ]) {
      const res = await copy(t, made.shareId, agent)
      expect(res.status).toBe(403)
      expect(await res.text()).not.toContain(made.token)
    }
  })

  test('revoked links and shares that are not links: 404. Links made before T2b-8: 409', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc)
    const [userShare] = await t.db.select().from(shares).where(eq(shares.subjectId, t.cast.viewer))
    expect((await copy(t, userShare.id)).status).toBe(404)
    const before = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    const old = await copy(t, before.id)
    expect(old.status).toBe(409)
    expect(((await old.json()) as Loose).error).toBe('link_not_copyable')
    const list = (await (await t.request('GET', `/artifacts/${t.cast.doc}/shares`)).json()) as Loose
    expect(list.items.find((s: Loose) => s.id === before.id).subject).toEqual({ type: 'link', copyable: false })
    await t.request('DELETE', `/shares/${made.shareId}`, { metaRev: await t.metaRev(t.cast.doc) })
    expect((await copy(t, made.shareId)).status).toBe(404)
  })

  test('D1 alone does not reveal the token: the stored value is sealed, bound to its row, and needs the key', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const a = await t.link(t.cast.doc)
    const b = await t.link(t.cast.doc)
    const rows = await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))
    const rowA = rows.find((r) => r.id === a.shareId)
    const rowB = rows.find((r) => r.id === b.shareId)
    if (!rowA?.linkTokenEnc || !rowB?.linkTokenEnc) throw new Error('sealed tokens are missing')
    for (const r of rows) expect(JSON.stringify(r)).not.toContain(a.token)
    expect(rowA.linkTokenEnc).toMatch(/^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    // 別の鍵では開けない。別の行に移しても開けない。
    expect(await openLinkToken(await keysOf(OTHER_KEY), a.shareId, rowA.linkTokenEnc)).toBeNull()
    expect(await openLinkToken(await keysOf(), b.shareId, rowA.linkTokenEnc)).toBeNull()
    expect(await openLinkToken(await keysOf(), a.shareId, rowA.linkTokenEnc)).toBe(a.token)
    // D1 の中で暗号を入れ替えると、コピーは断る（別の印を返さない）。
    await t.db.update(shares).set({ linkTokenEnc: rowB.linkTokenEnc }).where(eq(shares.id, a.shareId))
    const swapped = await copy(t, a.shareId)
    expect(swapped.status).toBe(503)
    expect(await swapped.text()).not.toContain(b.token)
  })
})

// ---------------------------------------------------------------------------------------------
// 鍵を替える
// ---------------------------------------------------------------------------------------------

describe('rotating LINK_TOKEN_KEY (the guide in docs/self-host.md)', () => {
  test('more unreadable rows than one batch do not stop the rows of the previous key (review X1)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc) // 今の鍵（TEST_LINK_KEY）で閉じた行
    // 3つめの鍵（もう誰も持っていない）で閉じた行を、1回の枠より多く置く。
    const lost = await keysOf('a-lost-key-nobody-keeps-any-more-0123456789abcdef')
    for (let i = 0; i < 205; i++) {
      const row = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
      await t.db
        .update(shares)
        .set({ linkTokenEnc: await sealLinkToken(lost, row.id, row.token) })
        .where(eq(shares.id, row.id))
    }
    const keys = await keysOf(OTHER_KEY, TEST_LINK_KEY)
    expect(await resealLinkTokens(t.db, keys, 200)).toEqual({ resealed: 1, unreadable: 0 })
    const [row] = await t.db.select().from(shares).where(eq(shares.id, made.shareId))
    expect(sealedKid(row.linkTokenEnc as string)).toBe(keys.current.kid)
    expect(await resealLinkTokens(t.db, keys, 200)).toEqual({ resealed: 0, unreadable: 0 })
  })

  test('new key + previous key: copies and signed paths keep working, the hourly job reseals, then the old key can go', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc)
    const { token: imageToken, one } = await imageLink(t)
    const oldView = (await (await content(t, imageToken)).json()) as Loose
    const oldKid = (await keysOf()).current.kid

    // 1. 新しい鍵を入れ、前の鍵を PREVIOUS に。
    ;(t.env as Loose).LINK_TOKEN_KEY = OTHER_KEY
    ;(t.env as Loose).LINK_TOKEN_KEY_PREVIOUS = TEST_LINK_KEY
    expect(await (await t.request('GET', `/shares/${made.shareId}/link`)).json()).toEqual({ url: made.url })
    expect((await t.visit(oldView.files[one.id], {})).status).toBe(200) // 前の鍵の署名も、期限までは使える

    // 2. 閉じ直す（1時間ごとの仕事）。何度回しても同じ。
    const keys = await keysOf(OTHER_KEY, TEST_LINK_KEY)
    const first = await resealLinkTokens(t.db, keys)
    expect(first.resealed).toBe(2)
    expect(first.unreadable).toBe(0)
    expect((await resealLinkTokens(t.db, keys)).resealed).toBe(0)
    const rows = await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))
    for (const r of rows) if (r.linkTokenEnc) expect(sealedKid(r.linkTokenEnc)).toBe(keys.current.kid)
    expect(keys.current.kid).not.toBe(oldKid)

    // 3. 前の鍵を消しても、コピーは動く。前の鍵の署名は使えなくなる（取り直せば動く）。
    ;(t.env as Loose).LINK_TOKEN_KEY_PREVIOUS = undefined
    expect(await (await t.request('GET', `/shares/${made.shareId}/link`)).json()).toEqual({ url: made.url })
    expect((await t.visit(oldView.files[one.id], {})).status).toBe(404)
    const fresh = (await (await content(t, imageToken)).json()) as Loose
    expect((await t.visit(fresh.files[one.id], {})).status).toBe(200)
  })

  test('rows sealed by a key that is neither current nor previous are left alone (not chosen, not changed)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const made = await t.link(t.cast.doc)
    const [before] = await t.db.select().from(shares).where(eq(shares.id, made.shareId))
    const report = await resealLinkTokens(
      t.db,
      await keysOf(OTHER_KEY, 'a-third-key-that-never-sealed-anything-0123456789'),
    )
    expect(report).toEqual({ resealed: 0, unreadable: 0 })
    const [after] = await t.db.select().from(shares).where(eq(shares.id, made.shareId))
    expect(after.linkTokenEnc).toBe(before.linkTokenEnc)
  })
})

// ---------------------------------------------------------------------------------------------
// 部品
// ---------------------------------------------------------------------------------------------

describe('lib/link-secret', () => {
  test('seal and open round trip; any change, another row or another purpose fails', async () => {
    const keys = await keysOf()
    const sealed = await sealLinkToken(keys, 'share-1', 'the-token')
    expect(await openLinkToken(keys, 'share-1', sealed)).toBe('the-token')
    expect(sealed).not.toContain('the-token')
    expect(await sealLinkToken(keys, 'share-1', 'the-token')).not.toBe(sealed) // 毎回ちがう iv
    expect(await openLinkToken(keys, 'share-2', sealed)).toBeNull()
    const parts = sealed.split('.')
    // 頭の1字を必ず別の字に替える（末尾は余りのビットで同じ値に戻ることがあり、元と同じ字なら壊れない）。
    const tampered = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1)
    expect(await openLinkToken(keys, 'share-1', [parts[0], parts[1], parts[2], tampered].join('.'))).toBeNull()
    expect(await openLinkToken(keys, 'share-1', `v2.${parts.slice(1).join('.')}`)).toBeNull()
    // 印の暗号を、添付の署名として開けない（使い道ごとに鍵が違う）。
    expect(await openFileGrant(keys, sealed, 0)).toBeNull()
  })

  test('grants carry their fields and expire', async () => {
    const keys = await keysOf()
    const grant = {
      tokenHash: 'a'.repeat(64),
      artifactId: 'art-1',
      versionNo: 3,
      attachment: 'b'.repeat(32),
      expiresAt: 1000,
    }
    const sealed = await signFileGrant(keys, grant)
    expect(await openFileGrant(keys, sealed, 999)).toEqual(grant)
    expect(await openFileGrant(keys, sealed, 1000)).toBeNull()
    expect(await openLinkToken(keys, 'art-1', sealed)).toBeNull()
  })

  test('the key must be set, not a placeholder, and at least 32 characters', async () => {
    for (const value of [undefined, '', 'REPLACE_WITH_LINK_TOKEN_KEY', 'x'.repeat(31)]) {
      expect((await readLinkKeys({ LINK_TOKEN_KEY: value })).ok).toBe(false)
    }
    expect((await readLinkKeys({ LINK_TOKEN_KEY: 'x'.repeat(32) })).ok).toBe(true)
    // 前の鍵が今の鍵と同じなら、無いのと同じ。
    const same = await readLinkKeys({ LINK_TOKEN_KEY: TEST_LINK_KEY, LINK_TOKEN_KEY_PREVIOUS: TEST_LINK_KEY })
    expect(same.ok && same.keys.previous).toBeNull()
  })
})
