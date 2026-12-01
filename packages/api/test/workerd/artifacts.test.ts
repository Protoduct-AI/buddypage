import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DevServer, startDevServer } from './dev-server'

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.t1-5a.jsonc'
let stateDir: string
let server: DevServer

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-t1-5a-'))
  const run = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', stateDir],
    { cwd: API_DIR, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } },
  )
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  server = await startDevServer({ config: CONFIG, stateDir })
})
afterAll(async () => {
  await server?.stop()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

async function fixture() {
  const response = await fetch(`${server.base}/fixtures/seed`, { method: 'POST' })
  expect(response.status).toBe(200)
  return (await response.json()) as {
    owner: string
    viewer: string
    outsider: string
    doc: string
    orgId: string
    otherOrgId: string
    firstFolder: string
    secondFolder: string
  }
}
function request(
  userId: string,
  method: string,
  path: string,
  body?: unknown,
  key?: string,
  headers?: Record<string, string>,
) {
  return fetch(`${server.base}/api${path}`, {
    method,
    headers: {
      'X-Test-User': userId,
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}
async function state(id: string) {
  return (await (await fetch(`${server.base}/fixtures/state/${id}`)).json()) as {
    artifacts: Array<{ title: string; metaRev: number }>
    audit: Array<{ action: string }>
    folders: Array<{ parentId: string | null }>
    notices: Array<{ notice: { kind: string; metaRev: number } }>
  }
}

test('real D1 serializes two creation requests with the same key', async () => {
  const t = await fixture()
  const payload = { kind: 'doc', title: 'parallel creation', orgId: t.orgId }
  const first = request(t.owner, 'POST', '/artifacts', payload, 'parallel')
  const second = request(t.owner, 'POST', '/artifacts', payload, 'parallel')
  const [a, b] = await Promise.all([first, second])
  expect([a.status, b.status]).toEqual([201, 201])
  expect([a, b].filter((r) => r.headers.get('Idempotent-Replayed') === 'true')).toHaveLength(1)
  const row = (await a.json()) as { id: string }
  expect(await b.json()).toEqual(row)
  expect((await state(row.id)).audit).toMatchObject([{ action: 'artifact.create' }])
})

test('real D1 rolls back the write and key when the audit fails', async () => {
  const t = await fixture()
  const change = (setting: 'on' | 'off') =>
    fetch(`${server.base}/fixtures/audit-failure/${setting}`, { method: 'POST' })
  const payload = { kind: 'doc', title: 'audit must be atomic', orgId: t.orgId }
  expect((await change('on')).status).toBe(200)
  try {
    expect((await request(t.owner, 'POST', '/artifacts', payload, 'rollback')).status).toBe(500)
    const list = await request(t.owner, 'GET', '/artifacts?q=audit%20must%20be%20atomic')
    expect(list.status).toBe(200)
    expect(await list.json()).toMatchObject({ items: [] })
  } finally {
    expect((await change('off')).status).toBe(200)
  }
  expect((await request(t.owner, 'POST', '/artifacts', payload, 'rollback')).status).toBe(201)
})

test('real D1 compares both title updates, preserves one audit event and calls the room once', async () => {
  const t = await fixture()
  const path = `/artifacts/${t.doc}`
  const replies = await Promise.all([
    request(t.owner, 'PATCH', path, { title: 'one', metaRev: 0 }),
    request(t.owner, 'PATCH', path, { title: 'two', metaRev: 0 }),
  ])
  expect(replies.map((r) => r.status).sort()).toEqual([200, 409])
  const result = await state(t.doc)
  expect(result.artifacts).toHaveLength(1)
  expect(result.artifacts[0]?.metaRev).toBe(1)
  expect(result.audit).toMatchObject([{ action: 'artifact.rename' }])
  expect(result.notices).toMatchObject([{ notice: { kind: 'title-changed', metaRev: 1 } }])
  expect((await request(t.viewer, 'GET', path)).status).toBe(200)
  expect((await request(t.outsider, 'GET', path)).status).toBe(404)
})

test('two opposing folder moves cannot leave a cycle in real D1', async () => {
  const t = await fixture()
  const responses = await Promise.all([
    request(t.owner, 'PATCH', `/folders/${t.firstFolder}`, { parentId: t.secondFolder }),
    request(t.owner, 'PATCH', `/folders/${t.secondFolder}`, { parentId: t.firstFolder }),
  ])
  expect(responses.filter((r) => r.status === 200)).toHaveLength(1)
  expect(responses.filter((r) => r.status === 409 || r.status === 422)).toHaveLength(1)
  const parents = [
    (await state(t.firstFolder)).folders[0]?.parentId,
    (await state(t.secondFolder)).folders[0]?.parentId,
  ]
  expect(parents.filter((parent) => parent === null)).toHaveLength(1)
})

test('real local R2 and D1 retry partial purge, preserve shared bytes and items under 30 days', async () => {
  const result = await fetch(`${server.base}/fixtures/purge`, { method: 'POST' })
  expect(result.status).toBe(200)
  const data = (await result.json()) as {
    old: string
    afterFailure: { objects: boolean[] }
    failed: unknown
  }
  expect(data).toMatchObject({
    attempts: 1,
    failedNotice: { purged: [], failed: [data.old], sweptIdempotencyKeys: true },
    afterFailedNotice: { old: 1, young: 1, pin: 1, objects: [true, true, true] },
    failed: { purged: [], failed: [data.old], sweptIdempotencyKeys: true },
    retry: { purged: [data.old], failed: [], sweptIdempotencyKeys: true },
    repeated: { purged: [], failed: [] },
    afterFailure: { old: 1, young: 1, pin: 1 },
    afterRetry: { old: 0, young: 1, pin: 0, objects: [false, true, false] },
    notices: [{ id: data.old }, { id: data.old }],
    // 監査は、消し始めた（最初の回の印付けと同じ batch）と、終わった（消した数）だけ（fix 58）。
    audit: [
      { action: 'artifact.purge', actorVia: 'system', detail: { stage: 'started', reason: 'retention' } },
      { action: 'artifact.purge', actorVia: 'system', detail: { stage: 'done', roomNotified: true } },
    ],
  })
  expect(data.afterFailure.objects.filter((present) => !present)).toHaveLength(1)
})

test('changed writes replay the committed response, and rejected writes release their key', async () => {
  const t = await fixture()
  const path = `/artifacts/${t.doc}`
  const stale = await request(t.owner, 'PATCH', path, { title: 'retryable', metaRev: 9 }, 'edit')
  expect(stale.status).toBe(409)
  const patch = { title: 'retryable', metaRev: 0 }
  const first = await request(t.owner, 'PATCH', path, patch, 'edit')
  const second = await request(t.owner, 'PATCH', path, patch, 'edit')
  expect(first.status).toBe(200)
  expect(second.status).toBe(200)
  expect(second.headers.get('Idempotent-Replayed')).toBe('true')
  expect(await second.json()).toEqual(await first.json())
  const trash = await request(t.owner, 'DELETE', path, undefined, 'trash')
  expect(trash.status).toBe(200)
  const again = await request(t.owner, 'DELETE', path, undefined, 'trash')
  expect(again.headers.get('Idempotent-Replayed')).toBe('true')
  expect(await again.json()).toEqual(await trash.json())
  const permanentPath = `/trash/${t.doc}`
  const purge = await request(t.owner, 'DELETE', permanentPath, undefined, 'purge')
  const purgedAgain = await request(t.owner, 'DELETE', permanentPath, undefined, 'purge')
  expect(purge.status).toBe(202)
  expect(purgedAgain.status).toBe(202)
  expect(purgedAgain.headers.get('Idempotent-Replayed')).toBe('true')
  expect(await purgedAgain.json()).toEqual(await purge.json())
  expect((await state(t.doc)).artifacts).toEqual([])
})

test('folder update and delete replay from the same transaction', async () => {
  const t = await fixture()
  const path = `/folders/${t.firstFolder}`
  for (const [method, body] of [
    ['PATCH', { name: 'New folder name' }],
    ['DELETE', undefined],
  ] as const) {
    const first = await request(t.owner, method, path, body, 'folder')
    const second = await request(t.owner, method, path, body, 'folder')
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(second.headers.get('Idempotent-Replayed')).toBe('true')
    expect(await second.json()).toEqual(await first.json())
  }
  expect((await state(t.firstFolder)).audit.map((row) => row.action)).toEqual(['folder.update', 'folder.delete'])
})

test('real D1 rechecks destination membership inside the create and duplicate inserts', async () => {
  for (const operation of ['create', 'duplicate']) {
    const t = await fixture()
    const path = operation === 'create' ? '/artifacts' : `/artifacts/${t.doc}/duplicate`
    const title = `permission race ${operation}`
    const payload = { title, orgId: t.otherOrgId, ...(operation === 'create' ? { kind: 'doc' } : {}) }
    const removed = await request(t.viewer, 'POST', path, payload, 'race', {
      'X-Test-Remove-Membership-In': t.otherOrgId,
    })
    expect(removed.status).toBe(404)
    expect(await removed.json()).toMatchObject({ error: 'not_found' })
    const source = await request(t.viewer, 'GET', `/artifacts/${t.doc}`)
    expect(source.status).toBe(200)
    const authorized = await request(t.viewer, 'POST', path, { ...payload, orgId: t.orgId }, 'race')
    expect(authorized.status).toBe(201)
  }
})

test('a worker that lost its idempotency claim cannot commit a creation', async () => {
  const t = await fixture()
  const payload = { kind: 'doc', orgId: t.orgId, title: 'claim lost' }
  const lost = await request(t.owner, 'POST', '/artifacts', payload, 'lost', { 'X-Test-Discard-Claim': 'lost' })
  expect(lost.status).toBe(409)
  expect(await lost.json()).toMatchObject({ error: 'idempotency_in_progress' })
  const list = await request(t.owner, 'GET', '/artifacts?q=claim%20lost')
  expect(await list.json()).toMatchObject({ items: [] })
  const retry = await request(t.owner, 'POST', '/artifacts', payload, 'lost')
  expect(retry.status).toBe(201)
})
