// T3a-4（MCP の board_create・board_read・board_edit と、HTTP の /api/boards）を、本物の workerd（wrangler dev）の上で確かめる。
// 入口は本物の src/index.ts（`withOAuth(本体のアプリ)`）。部屋は本物の room.ts（T2a-4 の見本 fixtures/t2a-4-worker.mjs を
// 使い回す。種まきに `kind: 'board'` を足した）。D1・KV・R2・Durable Object・Rate Limiting は手元の本物（miniflare）。
//
// 権限の表・照合・承認の細部は bun の中（src/mcp/board-tools.test.ts、src/routes/approvals.board.test.ts、
// src/routes/boards.test.ts）で確かめる。ここでは、本物の束ねでの通し（OAuth のエージェントがボードを作って読んで足す、
// 券の範囲が部屋より先に効く、公開共有中は承認を頼む、ボードの復元を断る、HTTP の経路が同じ答えを返す）を見る。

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
  stateDir = mkdtempSync(join(tmpdir(), 't3a-4-mcp-board-'))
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
      client_name: 'Workerd Board Agent',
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
  // ボードとして作る（T3a-4）。
  const res = await fetch(`${server.base}/__t2a4/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: OWNER_EMAIL, artifactId, title: artifactId, link: o.link === true, kind: 'board' }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { userId: string; orgId: string }
}

async function mint(userId: string, scopes: string[]) {
  const res = await fetch(`${server.base}/__t2a4/key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, scopes }),
  })
  return ((await res.json()) as { secret: string }).secret
}

describe('workerd: board tools through the real Worker entry and a real room', () => {
  test('an OAuth agent creates a board from units, reads it, adds a note into a section; nothing overlaps', async () => {
    await seed('board-t3a4-a')
    const agent = await connect('artifacts:read artifacts:write offline_access')
    const made = await call(agent, 'board_create', {
      title: '通し',
      units: [
        { type: 'section', id: 'sec_w', title: '課題', notes: ['一つ目', '二つ目'] },
        { type: 'flow', id: 'flow_w', steps: ['集める', '決める'] },
      ],
    })
    expect(made.isError).toBe(false)
    const id = made.data.id as string
    const read = await call(agent, 'board_read', { id })
    expect(read.isError).toBe(false)
    expect(read.text.startsWith('The JSON between the two data markers')).toBe(true)
    expect(read.data.outline.sections[0].notes.map((n: { text: string }) => n.text)).toEqual(['一つ目', '二つ目'])
    expect(read.data.capacity.level).toBe('ok')
    const edit = await call(agent, 'board_edit', {
      id,
      base_version: read.data.version,
      ops: [{ op: 'add_note', section: 'sec_w', text: '三つ目' }],
      idempotency_key: 'workerd-board-1',
    })
    expect(edit.isError).toBe(false)
    const again = await call(agent, 'board_edit', {
      id,
      base_version: read.data.version,
      ops: [{ op: 'add_note', section: 'sec_w', text: '三つ目' }],
      idempotency_key: 'workerd-board-1',
    })
    expect(again.data.version).toBe(edit.data.version)
    const after = await call(agent, 'board_read', { id })
    expect(after.data.outline.sections[0].notes.map((n: { text: string }) => n.text)).toEqual([
      '一つ目',
      '二つ目',
      '三つ目',
    ])
    // 部屋の中身そのもの（HTTP の経路で、同じ答え）で、重なりとはみ出しが0。
    const { userId } = await seed('board-t3a4-a2')
    const owner = await mint(userId, ['artifacts:read'])
    const http = await fetch(`${server.base}/api/boards/${id}`, { headers: { Authorization: `Bearer ${owner}` } })
    expect(http.status).toBe(200)
    const viaHttp = (await http.json()) as { version: number; text: string }
    expect(viaHttp.version).toBe(after.data.version)
    expect(viaHttp.text).toBe(after.data.text)
  }, 60_000)

  test('scopes come before the room: a read-only key cannot write; a key without read cannot read', async () => {
    const { userId } = await seed('board-t3a4-b')
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    const read = await call(owner, 'board_read', { id: 'board-t3a4-b' })
    expect(read.isError).toBe(false)
    const readOnly = await mint(userId, ['artifacts:read'])
    const edit = await call(readOnly, 'board_edit', {
      id: 'board-t3a4-b',
      base_version: read.data.version,
      ops: [{ op: 'add_note', text: 'x' }],
    })
    expect(edit.error).toMatchObject({ error: 'scope_missing', status: 403 })
    const writeOnly = await mint(userId, ['artifacts:write'])
    expect((await call(writeOnly, 'board_read', { id: 'board-t3a4-b' })).status).toBe(403)
    const http = await fetch(`${server.base}/api/boards/board-t3a4-b/edit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${readOnly}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_version: read.data.version, ops: [{ op: 'add_note', text: 'x' }] }),
    })
    expect(http.status).toBe(403)
    const after = await call(owner, 'board_read', { id: 'board-t3a4-b' })
    expect(after.data.version).toBe(read.data.version)
  }, 60_000)

  test('a publicly shared board is not changed without approval; restoring a board is refused', async () => {
    const { userId } = await seed('board-t3a4-c', { link: true })
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    const read = await call(owner, 'board_read', { id: 'board-t3a4-c' })
    const edit = await call(owner, 'board_edit', {
      id: 'board-t3a4-c',
      base_version: read.data.version,
      ops: [{ op: 'add_note', text: '公開中に足す' }],
    })
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    const http = await fetch(`${server.base}/api/boards/board-t3a4-c/edit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_version: read.data.version, ops: [{ op: 'add_note', text: '公開中に足す' }] }),
    })
    expect(http.status).toBe(202)
    const after = await call(owner, 'board_read', { id: 'board-t3a4-c' })
    expect(after.data.version).toBe(read.data.version)
    expect(after.data.text).not.toContain('公開中に足す')
    const restore = await call(owner, 'restore_version', { id: 'board-t3a4-c', version: 1 })
    expect(restore.error).toMatchObject({ error: 'board_restore_unavailable', status: 422 })
  }, 60_000)
})
