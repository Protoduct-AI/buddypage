// TQ-11（SPEC_parity_v02 10章、S1）: MCP の slides_create・slides_read・slides_edit で、ノート・章・本文の表とグラフを、
// 本物の workerd（wrangler dev）の上で通す。入口は本物の src/index.ts、部屋は本物の room.ts（見本 fixtures/t2a-4-worker.mjs）。
// 細部（上限、承認、下見）は bun の中（src/mcp/slides-notes.test.ts、src/routes/approvals.slides.test.ts）で確かめる。

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ACCESS_AUD, ACCESS_HOST, OWNER_EMAIL, type SigningKey, accessClaims, makeSigningKey } from './auth-keys'
import { type DevServer, startDevServer } from './dev-server'

const DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.t2a-4.jsonc'
let stateDir: string
let key: SigningKey
let server: DevServer

beforeAll(async () => {
  key = makeSigningKey()
  stateDir = mkdtempSync(join(tmpdir(), 'tq-11-mcp-slides-'))
  const migrated = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--config', CONFIG, '--local', '--persist-to', stateDir],
    { cwd: DIR, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdout: 'pipe', stderr: 'pipe' },
  )
  if (migrated.exitCode !== 0) throw new Error(`Local migrations failed: ${migrated.stderr.toString()}`)
  server = await startDevServer({
    config: CONFIG,
    stateDir,
    vars: {
      ACCESS_TEAM_DOMAIN: ACCESS_HOST,
      ACCESS_AUD,
      BOOTSTRAP_OWNER_EMAIL: OWNER_EMAIL,
      FIXTURE_JWKS: JSON.stringify({ keys: [key.jwk] }),
    },
  })
  // 持ち主（Access でログインした人）を作る。
  const me = await fetch(`${server.base}/api/me`, { headers: jwt() })
  expect(me.status).toBe(200)
}, 120_000)

afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

const jwt = () => ({ 'Cf-Access-Jwt-Assertion': key.sign(accessClaims()) })
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

async function connect(scope: string) {
  const s = server
  const reg = await fetch(`${s.base}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Workerd Slides Agent',
      redirect_uris: ['http://127.0.0.1:7777/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
    }),
  })
  expect(reg.status).toBe(201)
  const clientId = ((await reg.json()) as { client_id: string }).client_id
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: 'http://127.0.0.1:7777/callback',
    scope,
    state: 's1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  const page = await fetch(`${s.base}/oauth/authorize?${params}`, { headers: jwt() })
  expect(page.status).toBe(200)
  const html = await page.text()
  const data = JSON.parse(
    /<script type="application\/json" id="oauth-consent-data">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? 'null',
  ) as { handle: string; scopes: string[] }
  const cookie = (page.headers.getSetCookie()[0] ?? '').split(';')[0]
  const body = new URLSearchParams({ handle: data.handle, decision: 'approve' })
  for (const sc of data.scopes) body.append('scope', sc)
  const approved = await fetch(`${s.base}/oauth/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...jwt(), Cookie: cookie, Origin: s.base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  expect(approved.status).toBe(302)
  const code = new URL(approved.headers.get('Location') ?? '').searchParams.get('code') ?? ''
  const exchanged = await fetch(`${s.base}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier }),
  })
  expect(exchanged.status).toBe(200)
  return ((await exchanged.json()) as { access_token: string }).access_token
}

let rpcId = 0
async function call(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
  })
  const text = await res.text()
  const line = res.headers.get('Content-Type')?.includes('text/event-stream')
    ? (text
        .split('\n')
        .find((l) => l.startsWith('data:'))
        ?.slice(5) ?? 'null')
    : text
  let body: Record<string, unknown> | null = null
  try {
    body = JSON.parse(line) as Record<string, unknown>
  } catch {
    body = null
  }
  const result = body?.result as { content?: { text: string }[]; isError?: boolean } | undefined
  const out = result?.content?.[0]?.text ?? ''
  const m = /\n<data id="([0-9a-f]{16})">\n([\s\S]*)\n<\/data id="\1">$/.exec(out)
  return {
    status: res.status,
    isError: result?.isError === true,
    // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON をテストの中で読む
    data: (m ? JSON.parse(m[2] as string) : null) as any,
    // biome-ignore lint/suspicious/noExplicitAny: 断りの JSON をテストの中で読む
    error: (result?.isError ? JSON.parse(out) : null) as any,
    text: out,
  }
}

async function seed(artifactId: string, o: { link?: boolean } = {}) {
  // 持ち主を作るための種（中身はボード）。デッキは slides_create が作る。
  const res = await fetch(`${server.base}/__t2a4/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: OWNER_EMAIL, artifactId, title: artifactId, link: o.link === true, kind: 'board' }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { userId: string; orgId: string }
}

const TABLE = '| Region | Sales |\n| --- | --- |\n| Tokyo | 120 |\n| Osaka | 80 |'
const CHART = '```chart\ntype: bar\n| Month | Tokyo | Osaka |\n| --- | --- | --- |\n| Jan | 120 | 80 |\n```'

describe('workerd: S1 slides with notes, tables, charts and chapters through the real Worker entry and a real room', () => {
  test('one slides_create with 10 slides reads back the same; set_notes with an old base_version after a change is "slot_changed"', async () => {
    await seed('slides-tq11-a')
    const agent = await connect('artifacts:read artifacts:write offline_access')
    const slides = [
      { layout: 'title', slots: { title: '計画', subtitle: '営業部' }, notes: 'あいさつ', chapter: 'はじめに' },
      { layout: 'content', slots: { title: '1. 売上の中身', body: TABLE }, notes: '表を読む', chapter: '売上' },
      { layout: 'content', slots: { title: '月ごと', body: CHART }, notes: '- 東京\n- 大阪' },
      { layout: 'two_column', slots: { title: '比べる', body: TABLE, body2: CHART } },
      { layout: 'section', slots: { title: '来年' }, chapter: '来年' },
      { layout: 'content', slots: { title: '目標', body: '- 新規 10 社' }, notes: '根拠' },
      { layout: 'content', slots: { title: '体制', body: '5 人に増やす。' } },
      { layout: 'two_column', slots: { title: '前と後', body: '- 前', body2: '- 後' } },
      { layout: 'content', slots: { title: '予定', body: '1. 1月\n2. 4月' }, chapter: 'まとめ' },
      { layout: 'section', slots: { title: 'ありがとう' }, notes: '質問' },
    ]
    const made = await call(agent, 'slides_create', { title: 'S1', slides })
    expect(made.error).toBeNull()
    expect(made.data.slides).toHaveLength(10)
    const read = await call(agent, 'slides_read', { id: made.data.id })
    expect(read.error).toBeNull()
    const r = read.data
    expect(r.slides).toHaveLength(10)
    slides.forEach((want, i) => {
      const got = r.slides[i]
      const slots = Object.fromEntries(got.slots.map((x: { name: string; markdown: string }) => [x.name, x.markdown]))
      expect(slots).toEqual(i === 1 ? { ...want.slots, title: '1\\. 売上の中身' } : want.slots)
      expect(got.notes?.markdown).toBe(want.notes)
      expect(got.chapter).toBe(want.chapter)
    })
    expect(r.chapters.map((c: { title: string; count: number }) => [c.title, c.count])).toEqual([
      ['はじめに', 1],
      ['売上', 3],
      ['来年', 4],
      ['まとめ', 2],
    ])
    // ノートの番号: 書いた後の古い版で同じノートを書くと断られる。
    const first = r.slides[0].id as string
    const set = await call(agent, 'slides_edit', {
      id: made.data.id,
      base_version: r.version,
      ops: [{ op: 'set_notes', slide: first, markdown: '新しいあいさつ' }],
    })
    expect(set.error).toBeNull()
    const old = await call(agent, 'slides_edit', {
      id: made.data.id,
      base_version: r.version,
      ops: [{ op: 'set_notes', slide: first, markdown: '古い版から' }],
    })
    expect(old.error).toMatchObject({ error: 'conflict' })
    expect(old.error.problems[0]).toMatchObject({ reason: 'slot_changed', slide: first, slot: 'notes' })
    const again = await call(agent, 'slides_read', { id: made.data.id, slide: first })
    expect(again.data.slides[0].notes.markdown).toBe('新しいあいさつ')
  }, 60_000)
})
