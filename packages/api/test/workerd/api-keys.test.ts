import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DevServer, startDevServer, waitFor } from './dev-server'

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const CONFIG = 'test/workerd/fixtures/wrangler.t1-8a3.jsonc'

let stateDir: string
let server: DevServer

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'app-workerd-api-keys-'))
  const result = Bun.spawnSync(
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--config', CONFIG, '--persist-to', stateDir],
    { cwd: API_DIR, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' } },
  )
  if (result.exitCode !== 0) {
    throw new Error(`Local D1 migrations failed: ${result.stdout.toString()}\n${result.stderr.toString()}`)
  }
  server = await startDevServer({ config: CONFIG, stateDir })
  expect((await fetch(`${server.base}/fixture/setup`, { method: 'POST' })).status).toBe(204)
})

afterAll(async () => {
  try {
    await server?.stop()
  } finally {
    if (stateDir) rmSync(stateDir, { recursive: true, force: true })
  }
})

test('workerd: a real D1 key passes app.ts and stops on the request immediately after revocation', async () => {
  const management = `${server.base}/fixture/api-keys`
  const mint = await fetch(management, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test key', expiresInDays: 1 }),
  })
  expect(mint.status).toBe(201)
  expect(mint.headers.get('Cache-Control')).toBe('no-store')
  const { id, secret } = (await mint.json()) as { id: string; secret: string }
  expect(secret.startsWith('appk_') && secret.length === 48).toBe(true)

  const appRoute = `${server.base}/api/api-keys`
  const headers = { Authorization: `Bearer ${secret}` }
  const signedIn = await fetch(appRoute, { headers })
  expect(signedIn.status).toBe(403)
  expect(await signedIn.json()).toMatchObject({ error: 'session_required' })

  await waitFor(async () => {
    const res = await fetch(management)
    if (!res.ok) return false
    const body = await res.text()
    expect(body.includes(secret)).toBe(false)
    expect(body.includes('"hash"')).toBe(false)
    const { items } = JSON.parse(body) as { items: { id: string; lastUsedAt: number | null }[] }
    return typeof items.find((item) => item.id === id)?.lastUsedAt === 'number'
  }, 'D1 last_used_at written by the API gate')

  const revoke = await fetch(`${management}/${id}`, { method: 'DELETE' })
  expect(revoke.status).toBe(200)
  expect(await revoke.json()).toMatchObject({ id, revoked: true })
  const revoked = await fetch(appRoute, { headers })
  expect(revoked.status).toBe(401)
  expect(await revoked.json()).toMatchObject({ error: 'unauthorized' })

  expect((await fetch(`${management}/${id}`, { method: 'DELETE' })).status).toBe(200)
  const audit = await fetch(`${server.base}/fixture/audit`)
  expect(await audit.json()).toEqual(['api_key.create', 'api_key.revoke'])
})
