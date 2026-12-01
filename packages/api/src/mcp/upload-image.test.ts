// T2b-2: MCP の `upload_image`（SPEC v06 4章 T2b-2 の (3)、3a 章 R10）と、`/mcp` の入口の1通の上限。本物の OAuth の層と
// 入口（mcp-kit）、本物の部屋（文書）、本物の添付の経路（routes/attachments.ts。作り物の R2）。
//
// 判定の行:
// - 画像の道具で上げた画像を、doc_edit で指せる。
// - スクリプトを含む SVG を断る（SVG は全部断る）。
// - 大きさと種類の上限、公開共有中は不可、は今の決まりのまま。道具は元の大きさで 5 MiB まで（R10）。
// - 入口の1通の上限は 8 MiB。越える依頼は、体を読み切る前に断る。
import { describe, expect, mock, test } from 'bun:test'
import { and, eq, isNull } from 'drizzle-orm'
import { attachments } from '../db/schema'
import { seedArtifact, seedCast, seedLinkShare, seedOrg, seedShare } from '../db/seed'
import { ATTACHMENT_MAX_BYTES } from '../lib/attachments'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { ORIGIN, makeMcpWorld, readRpc } from '../test/mcp-kit'
import { MCP_REQUEST_MAX_BYTES } from './server'
import {
  MCP_IMAGE_MAX_BASE64_CHARS,
  MCP_IMAGE_MAX_BYTES,
  UPLOAD_IMAGE_DESCRIPTION,
  decodeStrictBase64,
} from './tools/upload-image'

const Room = await loadRoomClass(mock.module)

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** 頭が PNG の、決まった大きさのバイト列（中身は seed で変える）。 */
function png(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size)
  out.set(PNG_HEAD)
  for (let i = PNG_HEAD.length; i < size; i++) out[i] = (i * 31 + seed) & 0xff
  return out
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

async function setup() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    RL_WRITE: { limit: async () => ({ success: true }) },
  })
  const owner = await w.key(cast.owner)
  const rows = (id = cast.doc) =>
    w.db
      .select()
      .from(attachments)
      .where(and(eq(attachments.artifactId, id), isNull(attachments.versionNo)))
  return { w, cast, owner, r2, rows }
}

describe('upload_image', () => {
  test('an uploaded image can be shown with doc_edit, and doc_read shows it', async () => {
    const s = await setup()
    const up = await s.w.callTool(s.owner, 'upload_image', {
      id: s.cast.doc,
      data: b64(png(64)),
      file_name: 'chart.png',
      alt: '売上の図',
    })
    expect(up.error).toBeNull()
    const id = (up.data as Loose).attachment_id as string
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(up.data).toMatchObject({
      id: s.cast.doc,
      media_type: 'image/png',
      size_bytes: 64,
      markdown: `![売上の図](attachment:${id})`,
    })
    expect(await s.rows()).toHaveLength(1)
    // 上げただけでは、文書は変わらない。
    const before = (await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose
    expect(before.markdown).not.toContain(id)
    const edit = await s.w.callTool(s.owner, 'doc_edit', {
      id: s.cast.doc,
      base_version: before.version,
      ops: [{ op: 'insert_after', after: null, markdown: (up.data as Loose).markdown }],
      stream: false,
    })
    expect(edit.error).toBeNull()
    const after = (await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose
    expect(after.markdown).toContain(`(attachment:${id})`)
  })

  test('the same bytes again answer the same id and add no row; the tool is listed as writing', async () => {
    const s = await setup()
    const data = b64(png(80, 7))
    const a = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data })
    const b = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data })
    expect((b.data as Loose).attachment_id).toBe((a.data as Loose).attachment_id)
    expect((b.data as Loose).already_uploaded).toBe(true)
    expect((a.data as Loose).already_uploaded).toBeUndefined()
    expect(await s.rows()).toHaveLength(1)
    const listed = await s.w.listTools(s.owner)
    const tool = listed.tools.find((t) => t.name === 'upload_image')
    expect(tool?.annotations?.readOnlyHint).toBe(false)
    expect(tool?.description).toBe(UPLOAD_IMAGE_DESCRIPTION)
    expect(UPLOAD_IMAGE_DESCRIPTION).toContain('SVG is not accepted')
    expect(UPLOAD_IMAGE_DESCRIPTION).toContain('5 MiB')
  })

  test('SVG (with a script), HTML and other non-images are refused; nothing is stored', async () => {
    const s = await setup()
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>'
    const xmlSvg = `<?xml version="1.0"?>${svg}`
    const html = '<!doctype html><script>alert(1)</script>'
    for (const text of [svg, xmlSvg, html, 'GIF8', '\x89PNG']) {
      const r = await s.w.callTool(s.owner, 'upload_image', {
        id: s.cast.doc,
        data: b64(new TextEncoder().encode(text)),
      })
      expect([text.slice(0, 10), r.error?.error, r.error?.status]).toEqual([
        text.slice(0, 10),
        'unsupported_media_type',
        415,
      ])
    }
    expect(await s.rows()).toHaveLength(0)
    expect(s.r2.store.size).toBe(0)
  })

  test('base64 must be plain: a data: prefix, line breaks, spaces or other characters are refused', async () => {
    const s = await setup()
    const good = b64(png(31))
    expect(good.endsWith('=')).toBe(true)
    for (const data of [
      `data:image/png;base64,${good}`,
      `${good.slice(0, 8)}\n${good.slice(8)}`,
      `${good.slice(0, 8)} ${good.slice(8)}`,
      good.replace(/=+$/, ''),
      `${good.slice(0, -2)}-_`,
    ]) {
      const r = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data })
      expect(r.error).toMatchObject({ error: 'invalid_base64', status: 422 })
    }
    expect(decodeStrictBase64('AAAA')).toEqual(new Uint8Array([0, 0, 0]))
    expect(decodeStrictBase64('AA==')).toEqual(new Uint8Array([0]))
    expect(decodeStrictBase64('A===')).toBeNull()
    expect(decodeStrictBase64('AA=A')).toBeNull()
    expect(decodeStrictBase64('AAA')).toBeNull()
    expect(await s.rows()).toHaveLength(0)
  })

  test('up to 5 MiB passes; one byte more is refused before anything is stored (R10)', async () => {
    const s = await setup()
    expect(MCP_IMAGE_MAX_BYTES).toBe(5 * 1024 * 1024)
    expect(MCP_IMAGE_MAX_BYTES).toBeLessThan(ATTACHMENT_MAX_BYTES)
    const full = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data: b64(png(MCP_IMAGE_MAX_BYTES, 3)) })
    expect(full.error).toBeNull()
    expect((full.data as Loose).size_bytes).toBe(MCP_IMAGE_MAX_BYTES)
    // 5 MiB＋1 は、base64 の字数の上限の中に収まる（3バイトが4字）。バイトで数えて断る。
    const over = b64(png(MCP_IMAGE_MAX_BYTES + 1, 4))
    expect(over.length).toBeLessThanOrEqual(MCP_IMAGE_MAX_BASE64_CHARS)
    const refused = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data: over })
    expect(refused.error).toMatchObject({ error: 'image_too_large_for_tool', status: 413 })
    // 字数の上限を越える base64 は、入力の検査で断る（道具は動かない）。
    const tooLong = await s.w.callTool(s.owner, 'upload_image', {
      id: s.cast.doc,
      data: 'A'.repeat(MCP_IMAGE_MAX_BASE64_CHARS + 4),
    })
    expect(tooLong.isError).toBe(true)
    expect(await s.rows()).toHaveLength(1)
  })

  test('who may upload: editors and owners with artifacts:write; others are refused as before', async () => {
    const s = await setup()
    const data = b64(png(40, 9))
    const outsiderOrg = await seedOrg(s.w.db)
    const elsewhere = await seedArtifact(s.w.db, { orgId: outsiderOrg, ownerId: s.cast.outsider })
    const cases: [string, string, string][] = [
      ['editor', await s.w.key(s.cast.editor), 'ok'],
      ['commenter', await s.w.key(s.cast.commenter), 'role_insufficient'],
      ['viewer', await s.w.key(s.cast.viewer), 'role_insufficient'],
      ['owner read only', await s.w.key(s.cast.owner, ['artifacts:read']), 'scope_missing'],
      ['owner read+reply', await s.w.key(s.cast.owner, ['artifacts:read', 'comments:reply']), 'scope_missing'],
      ['member without share', await s.w.key(s.cast.member), 'not_found'],
    ]
    for (const [label, bearer, want] of cases) {
      const r = await s.w.callTool(bearer, 'upload_image', { id: s.cast.doc, data })
      expect(`${label}: ${r.error?.error ?? 'ok'}`).toBe(`${label}: ${want}`)
    }
    const other = await s.w.callTool(s.owner, 'upload_image', { id: elsewhere, data })
    expect(other.error).toMatchObject({ error: 'not_found', status: 404 })
    const trashed = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.trashed, data })
    expect(trashed.error?.error).toBe('not_found')
    // OAuth の許可でも同じ（書く範囲が要る）。
    const agent = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read artifacts:write' })
    expect(
      (await s.w.callTool(agent.access_token, 'upload_image', { id: s.cast.doc, data: b64(png(41)) })).error,
    ).toBeNull()
    const reader = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read' })
    expect((await s.w.callTool(reader.access_token, 'upload_image', { id: s.cast.doc, data })).error?.error).toBe(
      'scope_missing',
    )
  })

  test('a publicly shared document takes no image from an agent (as before); nothing is stored', async () => {
    const s = await setup()
    await seedLinkShare(s.w.db, { artifactId: s.cast.doc, createdBy: s.cast.owner })
    const r = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data: b64(png(50)) })
    expect(r.error).toMatchObject({ error: 'publicly_shared', status: 403 })
    expect(await s.rows()).toHaveLength(0)
    expect(s.r2.store.size).toBe(0)
  })

  test("a slide deck takes an image; slides_edit points to it; another deck's image is refused (R19)", async () => {
    const s = await setup()
    const deck = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'slides' })
    const other = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'slides' })
    const up = await s.w.callTool(s.owner, 'upload_image', { id: deck, data: b64(png(70, 5)), alt: '図' })
    expect(up.error).toBeNull()
    const id = (up.data as Loose).attachment_id as string
    expect(await s.rows(deck)).toHaveLength(1)
    const put = await s.w.callTool(s.owner, 'slides_edit', {
      id: deck,
      base_version: 0,
      ops: [{ op: 'add_slide', layout: 'image_left', slots: { title: 'T', image: (up.data as Loose).markdown } }],
    })
    expect(put.error).toBeNull()
    const read = (await s.w.callTool(s.owner, 'slides_read', { id: deck })).data as Loose
    expect(JSON.stringify(read)).toContain(`attachment:${id}`)
    // ほかのデッキに上げた画像は、このデッキでは指せない（何も書かない）。
    const foreign = await s.w.callTool(s.owner, 'slides_edit', {
      id: other,
      base_version: 0,
      ops: [{ op: 'add_slide', layout: 'image_left', slots: { title: 'T', image: `![x](attachment:${id})` } }],
    })
    expect(foreign.error).toMatchObject({ error: 'attachment_not_found', status: 422 })
    // 公開共有中のデッキには上げられない（文書と同じ）。
    await seedLinkShare(s.w.db, { artifactId: other, createdBy: s.cast.owner })
    const shared = await s.w.callTool(s.owner, 'upload_image', { id: other, data: b64(png(71)) })
    expect(shared.error).toMatchObject({ error: 'publicly_shared', status: 403 })
    expect(await s.rows(other)).toHaveLength(0)
  })

  test('boards and sheets are refused (readers learn the kind, others see not_found)', async () => {
    const s = await setup()
    const board = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'board' })
    const sheet = await seedArtifact(s.w.db, { orgId: s.cast.orgId, ownerId: s.cast.owner, kind: 'sheet' })
    for (const id of [board, sheet]) {
      const r = await s.w.callTool(s.owner, 'upload_image', { id, data: b64(png(20)) })
      expect(r.error).toMatchObject({ error: 'not_a_document', status: 422 })
      expect(await s.rows(id)).toHaveLength(0)
    }
    const member = await s.w.callTool(await s.w.key(s.cast.member), 'upload_image', { id: board, data: b64(png(20)) })
    expect(member.error?.error).toBe('not_found')
  })

  test('the write freeze stops the tool', async () => {
    const s = await setup()
    s.w.setEnv({ WRITE_FREEZE: '1' })
    const r = await s.w.callTool(s.owner, 'upload_image', { id: s.cast.doc, data: b64(png(20)) })
    expect(r.error).toMatchObject({ error: 'maintenance', status: 503 })
  })
})

describe('/mcp: one request is at most 8 MiB (R10)', () => {
  const post = (s: Awaited<ReturnType<typeof setup>>, body: BodyInit, headers: Record<string, string> = {}) =>
    s.w.worker.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Host: new URL(ORIGIN).host,
          Authorization: `Bearer ${s.owner}`,
          ...headers,
        },
        body,
        // biome-ignore lint/suspicious/noExplicitAny: Bun の Request は duplex を受ける
        ...({ duplex: 'half' } as any),
      }) as never,
      s.w.world.env,
      { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
    )

  test('the limit is 8 MiB, above the largest image call (5 MiB as base64 in JSON)', () => {
    expect(MCP_REQUEST_MAX_BYTES).toBe(8 * 1024 * 1024)
    const envelope = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'upload_image', arguments: { id: 'x'.repeat(64), data: 'A'.repeat(MCP_IMAGE_MAX_BASE64_CHARS) } },
    })
    expect(envelope.length).toBeLessThan(MCP_REQUEST_MAX_BYTES)
  })

  test('a declared length over the limit is refused without reading the body', async () => {
    const s = await setup()
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        controller.enqueue(new Uint8Array(1024))
      },
    })
    const res = await post(s, stream, { 'Content-Length': String(MCP_REQUEST_MAX_BYTES + 1) })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ error: 'request_too_large' })
    // 読まずに断った（ReadableStream は始めに1回だけ引かれることがある）。
    expect(pulled).toBeLessThanOrEqual(1)
  })

  test('a body that grows over the limit without a length is cut off as soon as it passes the limit', async () => {
    const s = await setup()
    const chunk = 256 * 1024
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk
        controller.enqueue(new Uint8Array(chunk).fill(0x20))
        if (sent > 64 * 1024 * 1024) controller.close()
      },
    })
    const res = await post(s, stream)
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ error: 'request_too_large' })
    // 上限を越えた所で止めた（64 MiB を読み切っていない）。
    expect(sent).toBeLessThan(MCP_REQUEST_MAX_BYTES + 8 * chunk)
  })

  test('a request between the old 4 MiB and 8 MiB reaches the tool (the 5 MiB image)', async () => {
    const s = await setup()
    const data = b64(png(MCP_IMAGE_MAX_BYTES, 11))
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'upload_image', arguments: { id: s.cast.doc, data } },
    })
    expect(body.length).toBeGreaterThan(4 * 1024 * 1024)
    const res = await post(s, body)
    expect(res.status).toBe(200)
    const rpc = (await readRpc(res)) as Loose
    expect(rpc.result.isError).toBeUndefined()
    expect(await s.rows()).toHaveLength(1)
  })

  /** 引かれた回数を数える、終わらない体。 */
  const counted = () => {
    const seen = { pulls: 0 }
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        seen.pulls += 1
        controller.enqueue(new Uint8Array(256 * 1024).fill(0x20))
      },
    })
    return { seen, stream }
  }

  test('R19 (a): without a valid key, or over the rate limit, a large body is refused without being read', async () => {
    const s = await setup()
    for (const bearer of [null, 'appk_not_a_real_key', `${s.owner}x`]) {
      const { seen, stream } = counted()
      const res = await s.w.worker.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Host: new URL(ORIGIN).host,
            ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          },
          body: stream,
          // biome-ignore lint/suspicious/noExplicitAny: Bun の Request は duplex を受ける
          ...({ duplex: 'half' } as any),
        }) as never,
        s.w.world.env,
        { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
      )
      expect([String(bearer).slice(0, 12), res.status]).toEqual([String(bearer).slice(0, 12), 401])
      expect(seen.pulls).toBeLessThanOrEqual(1)
    }
    // 回数の上限を越えた依頼も、体を読まずに 429。
    const limited = await makeMcpWorld(mock.module, { mcpLimit: 0 })
    await limited.person('u-rl')
    const bearer = await limited.key('u-rl')
    const { seen, stream } = counted()
    const res = await limited.worker.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Host: new URL(ORIGIN).host,
          Authorization: `Bearer ${bearer}`,
          'Content-Length': String(MCP_REQUEST_MAX_BYTES + 1),
        },
        body: stream,
        // biome-ignore lint/suspicious/noExplicitAny: Bun の Request は duplex を受ける
        ...({ duplex: 'half' } as any),
      }) as never,
      limited.world.env,
      { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
    )
    expect(res.status).toBe(429)
    expect(seen.pulls).toBeLessThanOrEqual(1)
  })

  test('R19 (b): other tools keep their own limits: a 5 MiB argument is refused as before', async () => {
    const s = await setup()
    const big = 'あ'.repeat(Math.floor((5 * 1024 * 1024) / 3))
    const version = ((await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose).version
    const calls: [string, Record<string, unknown>][] = [
      ['doc_create', { title: 'x', markdown: big }],
      [
        'doc_edit',
        {
          id: s.cast.doc,
          base_version: version,
          ops: [{ op: 'insert_after', after: null, markdown: big }],
          stream: false,
        },
      ],
      ['reply_comment', { thread_id: 'thread-x', body: big }],
      ['ask_user', { id: s.cast.doc, question: big, options: ['A', 'B'], wait_seconds: 0 }],
      ['slides_create', { title: 'x', slides: [{ layout: 'title', slots: { title: big } }] }],
      ['board_create', { title: 'x', units: [{ type: 'section', id: 'sec_a', title: big, notes: [] }] }],
    ]
    for (const [name, args] of calls) {
      const r = await s.w.callTool(s.owner, name, args)
      // 道具の断り（too_large）か、入力の検査の上限（Too big）。どちらも大きさで断っている。
      const why = r.error?.error ?? (/Too big/.test(r.text) ? 'too_big' : r.text.slice(0, 80))
      expect([name, ['too_large', 'too_big'].includes(why)]).toEqual([name, true])
    }
    expect(((await s.w.callTool(s.owner, 'doc_read', { id: s.cast.doc })).data as Loose).version).toBe(version)
  })

  test('small requests and broken JSON answer as before', async () => {
    const s = await setup()
    const ok = await post(s, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
    expect(ok.status).toBe(200)
    const broken = await post(s, '{"jsonrpc":')
    expect(broken.status).toBe(400)
    const notJson = await post(s, 'x', { 'Content-Type': 'text/plain' })
    expect(notJson.status).toBe(415)
  })
})
