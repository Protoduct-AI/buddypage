// T2a-4（MCP の doc_create・doc_read・doc_edit と、HTTP の /api/docs）を、本物の workerd（wrangler dev）の上で確かめる。
// 入口は本物の src/index.ts（`withOAuth(本体のアプリ)`）。部屋は本物の room.ts（行き先の形だけ切り替えられる見本。
// fixtures/t2a-4-worker.mjs）。D1・KV・R2・Durable Object・Rate Limiting は手元の本物（miniflare）。
//
// 権限の表・照合・異体字の細部は bun の中（src/mcp/doc-tools.test.ts、src/routes/docs.test.ts）で確かめる。ここでは、
// 本物の束ねでの通し（OAuth のエージェントが読んで書く、流す書き込みが本物の待ちで終わる、券の範囲が部屋より先に
// 効く、公開共有中は断る、本体の既定（切り替え前）では doc_create が断る、HTTP の経路が同じ答えを返す）を見る。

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
  stateDir = mkdtempSync(join(tmpdir(), 't2a-4-mcp-doc-'))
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
      client_name: 'Workerd Doc Agent',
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
  const res = await fetch(`${server.base}/__t2a4/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: OWNER_EMAIL, artifactId, title: artifactId, link: o.link === true }),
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

describe('workerd: doc tools through the real Worker entry and a real room', () => {
  test('an OAuth agent reads a new document, writes into it (streaming), and reads the result', async () => {
    await seed('doc-t2a4-a')
    const agent = await connect('artifacts:read artifacts:write offline_access')
    const read = await call(agent, 'doc_read', { id: 'doc-t2a4-a' })
    expect(read.isError).toBe(false)
    expect(read.data.blocks).toHaveLength(1)
    const first = read.data.blocks[0].id as string
    const edit = await call(agent, 'doc_edit', {
      id: 'doc-t2a4-a',
      base_version: read.data.version,
      ops: [
        { op: 'replace_block', id: first, markdown: '# 計画\n\n最初の段落です。少しずつ書かれていきます。' },
        { op: 'insert_after', after: null, markdown: '- 一つ目\n- 二つ目' },
      ],
    })
    expect(edit.isError).toBe(false)
    expect(edit.data.version).toBe(read.data.version + 1)
    expect(edit.data.streamed).toBeGreaterThan(1)
    const again = await call(agent, 'doc_read', { id: 'doc-t2a4-a' })
    expect(again.data.version).toBe(edit.data.version)
    expect(again.data.markdown).toContain('# 計画')
    expect(again.data.markdown).toContain('- 一つ目')
    expect(again.data.blocks.map((b: { type: string }) => b.type)).toEqual(['bullet_list', 'heading', 'paragraph'])
  }, 60_000)

  test('scopes are checked before the room: a read-only key cannot write; a key without read cannot reach /mcp or GET /api/docs', async () => {
    const { userId } = await seed('doc-t2a4-b')
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    const read = await call(owner, 'doc_read', { id: 'doc-t2a4-b' })
    const readOnly = await mint(userId, ['artifacts:read'])
    const edit = await call(readOnly, 'doc_edit', {
      id: 'doc-t2a4-b',
      base_version: read.data.version,
      ops: [{ op: 'insert_after', after: null, markdown: 'x' }],
    })
    expect(edit.error).toMatchObject({ error: 'scope_missing', status: 403 })
    const writeOnly = await mint(userId, ['artifacts:write'])
    expect((await call(writeOnly, 'doc_read', { id: 'doc-t2a4-b' })).status).toBe(403)
    const http = await fetch(`${server.base}/api/docs/doc-t2a4-b`, {
      headers: { Authorization: `Bearer ${writeOnly}` },
    })
    expect(http.status).toBe(403)
    expect(((await http.json()) as { error: string }).error).toBe('scope_missing')
    const after = await call(owner, 'doc_read', { id: 'doc-t2a4-b' })
    expect(after.data.version).toBe(read.data.version)
  }, 60_000)

  test('a publicly shared document is not changed without approval: an approval is asked for; nothing changes', async () => {
    const { userId } = await seed('doc-t2a4-c', { link: true })
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    const read = await call(owner, 'doc_read', { id: 'doc-t2a4-c' })
    const edit = await call(owner, 'doc_edit', {
      id: 'doc-t2a4-c',
      base_version: read.data.version,
      ops: [{ op: 'insert_after', after: null, markdown: '公開中に書く' }],
    })
    expect(edit.error).toBeNull()
    expect(edit.data).toMatchObject({ status: 'approval_required' })
    const after = await call(owner, 'doc_read', { id: 'doc-t2a4-c' })
    expect(after.data.version).toBe(read.data.version)
    expect(after.data.markdown).not.toContain('公開中に書く')
  }, 60_000)

  test('after the T2a-5 switch, doc_create makes a document; a room still pinned to the stage 1 form is refused by doc_read', async () => {
    const { userId, orgId } = await seed('doc-t2a4-d')
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    // T2a-5 で本体の既定がエディターの形になったので、作る経路は通る。
    const made = await call(owner, 'doc_create', { title: '作れる', markdown: '最初の段落', orgId })
    expect(made.isError).toBe(false)
    const listed = await call(owner, 'list_artifacts', {})
    expect(listed.data.items.map((x: { title: string }) => x.title)).toContain('作れる')
    const made1 = await call(owner, 'doc_read', { id: made.data.id })
    expect(made1.data.markdown).toContain('最初の段落')
    // この文書の部屋だけ、行き先を段1の形にする（切り替え前の配置と同じ）。素の文字の文書は、理由つきで断る。
    const t = await fetch(`${server.base}/__t2a4/target?artifact=doc-t2a4-d&v=1`, { method: 'POST' })
    expect(t.status).toBe(200)
    const read = await call(owner, 'doc_read', { id: 'doc-t2a4-d' })
    expect(read.error).toMatchObject({ error: 'not_editor_form', status: 409 })
  }, 60_000)

  test('HTTP: the same content and the stored characters (variation selectors stay) through /api/docs', async () => {
    const { userId } = await seed('doc-t2a4-e')
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    const auth = { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' }
    const first = (await (await fetch(`${server.base}/api/docs/doc-t2a4-e`, { headers: auth })).json()) as {
      version: number
      blocks: { id: string }[]
    }
    const IVS = '\u{E0100}'
    const put = await fetch(`${server.base}/api/docs/doc-t2a4-e/edit`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        base_version: first.version,
        ops: [{ op: 'replace_block', id: first.blocks[0]?.id, markdown: `葛${IVS}城さん` }],
        stream: false,
      }),
    })
    expect(put.status).toBe(200)
    // エージェントは印の無い文字を読み、別の語を置き換える。印は残る。
    const seen = await call(owner, 'doc_read', { id: 'doc-t2a4-e' })
    expect(seen.data.markdown).toContain('葛城さん')
    const edit = await call(owner, 'doc_edit', {
      id: 'doc-t2a4-e',
      base_version: seen.data.version,
      ops: [{ op: 'replace_text', id: seen.data.blocks[0].id, find: 'さん', replace: '様' }],
      stream: false,
    })
    expect(edit.isError).toBe(false)
    const raw = (await (await fetch(`${server.base}/api/docs/doc-t2a4-e`, { headers: auth })).json()) as {
      markdown: string
    }
    expect(raw.markdown).toContain(`葛${IVS}城様`)
  }, 60_000)

  test('idempotency keys: the same doc_edit and the same POST /api/docs are applied once on the real Worker and room', async () => {
    const { userId, orgId } = await seed('doc-t2a4-f')
    const owner = await mint(userId, ['artifacts:read', 'artifacts:write'])
    const read = await call(owner, 'doc_read', { id: 'doc-t2a4-f' })
    const args = {
      id: 'doc-t2a4-f',
      base_version: read.data.version,
      ops: [{ op: 'insert_after', after: null, markdown: '一度だけ入る' }],
      stream: false,
      idempotency_key: 'wk-1',
    }
    const a = await call(owner, 'doc_edit', args)
    const b = await call(owner, 'doc_edit', args)
    expect(a.isError).toBe(false)
    expect(b.data).toMatchObject({ version: a.data.version, replayed: true })
    const after = await call(owner, 'doc_read', { id: 'doc-t2a4-f' })
    expect(after.data.markdown.split('一度だけ入る').length).toBe(2)
    // 同じキーの POST /api/docs を2回: 文書は1つだけできる（2回目は1回目の答えを返す）。
    const auth = { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'wk-2' }
    const create = () =>
      fetch(`${server.base}/api/docs`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ title: '一度だけ作る', markdown: '中身', orgId }),
      })
    const first = await create()
    const second = await create()
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(second.headers.get('Idempotent-Replayed')).toBe('true')
    const firstBody = (await first.json()) as { id: string; version: number }
    const secondBody = (await second.json()) as { id: string; version: number }
    expect(secondBody.id).toBe(firstBody.id)
    expect(secondBody.version).toBe(firstBody.version)
    const content = await call(owner, 'doc_read', { id: firstBody.id })
    expect(content.data.markdown.split('中身').length).toBe(2) // 中身も1回だけ
    const listed = await call(owner, 'list_artifacts', {})
    expect(listed.data.items.filter((x: { title: string }) => x.title === '一度だけ作る')).toHaveLength(1)
  }, 60_000)
})
