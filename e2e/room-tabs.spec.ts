import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import type {} from './fixtures/room-tabs'

const roomUrl = '/api/artifacts/same-room/room'
const pageUrl = '/room-tabs-fixture'
const step1 = Buffer.from([0, 0, 1, 0])
const step2 = Buffer.from([0, 1, 2, 0, 0])
let bundle: string

test.beforeAll(() => {
  bundle = execFileSync(
    'bun',
    ['build', fileURLToPath(new URL('./fixtures/room-tabs.ts', import.meta.url)), '--target=browser'],
    { encoding: 'utf8' },
  )
})

type Role = 'editor' | 'viewer'

function hello(role: Role, rulesOk = true) {
  return `__YPS:${JSON.stringify({
    type: 'hello',
    role,
    canEdit: role === 'editor' && rulesOk,
    kind: 'doc',
    rulesVersion: rulesOk ? 1 : 2,
    rulesOk,
    frozen: false,
    rev: 0,
  })}`
}

async function fixture(
  page: Page,
  config: { role: Role; ticketStatus?: number; rulesOk?: boolean; ticketVersion?: number },
) {
  const sockets: WebSocketRoute[] = []
  const tokens: string[] = []
  const frames: Buffer[] = []
  let requests = 0
  await page.route(`**${pageUrl}`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Room tabs test</title><script type="module" src="/room-tabs-test.js"></script></head><body></body></html>',
    }),
  )
  await page.route('**/room-tabs-test.js', (route) => route.fulfill({ contentType: 'text/javascript', body: bundle }))
  await page.route(`**${roomUrl}-ticket`, (route) => {
    requests++
    if (config.ticketStatus) return route.fulfill({ status: config.ticketStatus, json: {} })
    return route.fulfill({
      json: { ticket: `ticket-${requests}`, role: config.role, rulesVersion: config.ticketVersion ?? 1 },
    })
  })
  await page.routeWebSocket(`**${roomUrl}?*`, (socket) => {
    sockets.push(socket)
    tokens.push(new URL(socket.url()).searchParams.get('ticket') ?? '')
    socket.send(hello(config.role, config.rulesOk))
    socket.send(step1)
    socket.onMessage((message) => {
      if (typeof message === 'string') return
      const frame = Buffer.from(message)
      frames.push(frame)
      if (frame[0] === 0 && frame[1] === 0) socket.send(step2)
    })
  })
  await page.goto(pageUrl)
  await page.waitForFunction(() => !!window.roomTabs)
  return { sockets, tokens, frames, requests: () => requests }
}

const state = (page: Page) => page.evaluate(() => window.roomTabs.state())
const content = (page: Page) => page.evaluate(() => window.roomTabs.value())
const append = (page: Page, value: string) => page.evaluate((s) => window.roomTabs.append(s), value)
const client = (page: Page) => page.evaluate(() => window.roomTabs.client())

test('only the room can deliver edits between editor and reader tabs on the same origin', async ({ context, page }) => {
  const viewer = await context.newPage()
  const writerWire = await fixture(page, { role: 'editor' })
  const readerWire = await fixture(viewer, { role: 'viewer' })
  expect(new URL(page.url()).origin).toBe(new URL(viewer.url()).origin)
  await expect.poll(() => state(page)).toEqual({ status: 'connected', role: 'editor', canEdit: true, rulesVersion: 1 })
  await expect
    .poll(() => state(viewer))
    .toEqual({ status: 'connected', role: 'viewer', canEdit: false, rulesVersion: 1 })

  await append(page, 'real edit')
  await expect.poll(() => writerWire.frames.some((f) => f.includes('real edit'))).toBe(true)
  await viewer.waitForTimeout(250) // Give a real browser's BroadcastChannel a chance to deliver before the room sends.
  expect(await content(viewer)).toBe('')
  const update = writerWire.frames.find((f) => f.includes('real edit'))
  if (!update) throw new Error('the editor did not produce a room update')
  readerWire.sockets[0].send(update)
  await expect.poll(() => content(viewer)).toBe('real edit')

  await append(viewer, ' forbidden')
  await expect.poll(() => readerWire.frames.some((f) => f.includes(' forbidden'))).toBe(true)
  await page.waitForTimeout(250)
  expect(await content(page)).toBe('real edit')
  expect(writerWire.frames.some((f) => f.includes(' forbidden'))).toBe(false)
})

test('the provider retries an initial 503 and keeps unsaved text on 4500 and 4503 with fresh tickets', async ({
  page,
}) => {
  const config: Parameters<typeof fixture>[1] = { role: 'editor', ticketStatus: 503 }
  const wire = await fixture(page, config)
  await expect.poll(() => state(page)).toEqual({ status: 'retrying', canEdit: false })
  expect(wire.sockets).toHaveLength(0)
  delete config.ticketStatus
  await expect.poll(() => state(page)).toEqual({ status: 'connected', role: 'editor', canEdit: true, rulesVersion: 1 })
  const firstClient = await client(page)
  await append(page, 'unconfirmed')
  for (const code of [4500, 4503]) {
    const before = wire.sockets.length
    config.ticketStatus = 503
    await wire.sockets.at(-1)?.close({ code })
    await expect.poll(() => state(page)).toEqual({ status: 'retrying', canEdit: false })
    const count = wire.requests()
    await expect.poll(() => wire.requests()).toBeGreaterThan(count)
    expect(wire.sockets).toHaveLength(before)
    expect(await content(page)).toBe('unconfirmed')
    delete config.ticketStatus
    const frames = wire.frames.length
    await expect.poll(() => wire.sockets.length).toBe(before + 1)
    await expect.poll(() => state(page)).toMatchObject({ status: 'connected' })
    expect(await client(page)).toBe(firstClient)
    expect(wire.frames.slice(frames).some((f) => f[1] === 1 && f.includes('unconfirmed'))).toBe(true)
  }
  expect(new Set(wire.tokens).size).toBe(wire.tokens.length)
})

test('downgrade after an offline deletion replaces the document before it reconnects', async ({ page }) => {
  const config: Parameters<typeof fixture>[1] = { role: 'editor' }
  const wire = await fixture(page, config)
  await expect.poll(() => state(page)).toMatchObject({ status: 'connected', canEdit: true })
  await append(page, 'ABC')
  await expect.poll(() => wire.frames.some((f) => f.includes('ABC'))).toBe(true)
  const canonical = wire.frames.find((f) => f.includes('ABC'))
  if (!canonical) throw new Error('the writer did not produce a canonical update')
  const oldClient = await client(page)
  config.ticketStatus = 503
  await wire.sockets[0].close({ code: 1001 })
  await expect.poll(() => state(page)).toMatchObject({ status: 'retrying' })
  await page.evaluate(() => window.roomTabs.remove(1))
  expect(await content(page)).toBe('AC')
  config.role = 'viewer'
  delete config.ticketStatus
  await expect.poll(() => state(page)).toEqual({ status: 'connected', role: 'viewer', canEdit: false, rulesVersion: 1 })
  expect(await client(page)).not.toBe(oldClient)
  wire.sockets[1].send(canonical)
  await expect.poll(() => content(page)).toBe('ABC')
})

test('4401 resets local state; 4403 stops ticket requests', async ({ page }) => {
  const config: Parameters<typeof fixture>[1] = { role: 'editor' }
  const wire = await fixture(page, config)
  await expect.poll(() => state(page)).toMatchObject({ status: 'connected' })
  const oldClient = await client(page)
  await append(page, 'discard')
  config.role = 'viewer'
  await wire.sockets[0].close({ code: 4401 })
  await expect.poll(() => state(page)).toEqual({ status: 'connected', role: 'viewer', canEdit: false, rulesVersion: 1 })
  expect(await client(page)).not.toBe(oldClient)
  expect(await content(page)).toBe('')
  await wire.sockets[1].close({ code: 4403 })
  await expect.poll(() => state(page)).toEqual({ status: 'forbidden', canEdit: false })
  const requests = wire.requests()
  await page.waitForTimeout(400)
  expect(wire.requests()).toBe(requests)
})

test('a mismatching rules version stops editing before sync', async ({ page }) => {
  const wire = await fixture(page, { role: 'editor', rulesOk: false })
  await expect.poll(() => state(page)).toEqual({ status: 'reload-required', canEdit: false })
  expect(wire.sockets).toHaveLength(1)
})

test('a ticket endpoint can require reload or reject a revoked session without opening a socket', async ({ page }) => {
  const wrong = await fixture(page, { role: 'editor', ticketVersion: 2 })
  await expect.poll(() => state(page)).toEqual({ status: 'reload-required', canEdit: false })
  expect(wrong.sockets).toHaveLength(0)
  const revokedPage = await page.context().newPage()
  const revoked = await fixture(revokedPage, { role: 'editor', ticketStatus: 404 })
  await expect.poll(() => state(revokedPage)).toEqual({ status: 'forbidden', canEdit: false })
  expect(revoked.sockets).toHaveLength(0)
})
