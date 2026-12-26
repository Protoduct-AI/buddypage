// TX-1b（守りの一覧 R1・N3）: 部屋の接続券を、記録（`console.*`）に出さない。
// 券は WebSocket の URL の問い合わせに入るので、経路が URL・問い合わせ・券を記録に書けば、記録を読める人が 60 秒の間に使える。
// 本物の経路（createRoomRoutes と本物の判定、手元の SQLite）を通して、券を出す・つなぐ（通る・断る・部屋が失敗する）の
// 全部の間、`console` の全部の口を捕まえ、券の全体・頭（中身）・署名のどれも出ないことを見る。
// 部屋（Durable Object）に渡るのは、確かめた後の ID だけ（券そのものは渡らない。下の「部屋への要求」で見る）。
// 見る範囲は「記録」と「部屋への要求」まで。答え（本文・ヘッダー）は、券を出した本人に戻るだけなので、ここでは見ない。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { seedCast } from '../db/seed'
import { ROOM_HEADER } from '../room/wire'
import { makeDb } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { createRoomRoutes } from './room'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
// テスト用の値（秘密ではない）。入場券を作れる長さにしてある。
const TEST_SECRET = 'test-room-ticket-value-for-the-log-test-0123456789abcdef'

const METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
let written: string[] = []
const saved = new Map<string, (...args: unknown[]) => void>()

beforeEach(() => {
  written = []
  for (const m of METHODS) {
    saved.set(m, console[m])
    console[m] = (...args: unknown[]) => {
      written.push(
        args
          .map((a) =>
            a instanceof Error ? `${a.name} ${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a),
          )
          .join(' '),
      )
    }
  }
})
afterEach(() => {
  for (const m of METHODS) console[m] = saved.get(m) as never
})

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const clock = { now: NOW }
  const roomRequests: Request[] = []
  let roomAnswer: 'ok' | 'throw' = 'ok'
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    RL_ROOM_TICKET: { limit: async () => ({ success: true }) },
    ROOM_TICKET_SECRET: TEST_SECRET,
    ROOM: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (req: Request) => {
          roomRequests.push(req)
          if (roomAnswer === 'throw') throw new Error('the room is down')
          return new Response('room', { status: 200 })
        },
      }),
    },
  } as unknown as AppEnv['Bindings']
  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  app.route('/api', createRoomRoutes({ now: () => clock.now }))
  let n = 0
  const call = async (
    userId: string,
    method: string,
    path: string,
    headers: Record<string, string> = {},
    e = env,
    body?: unknown,
  ) => {
    const name = String(++n)
    people.set(name, { via: 'session', userId, loginProvider: 'access' })
    try {
      return await app.request(
        `${ORIGIN}/api${path}`,
        {
          method,
          headers: { 'X-Fixture-Person': name, Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        e,
      )
    } finally {
      people.delete(name)
    }
  }
  // 画面と同じく、決まりの版・部屋の世代・文書のクライアント番号を名乗る（TC-2 で券に入るようになった値）。
  const issue = async (userId: string, claim: unknown = { rulesVersion: 1, generation: 3, clientId: 123456789 }) => {
    const res = await call(userId, 'POST', `/artifacts/${cast.doc}/room-ticket`, {}, env, claim)
    expect(res.status).toBe(200)
    return ((await res.json()) as { ticket: string }).ticket
  }
  const connect = (
    userId: string,
    ticket: string,
    headers: Record<string, string> = { Upgrade: 'websocket' },
    e = env,
  ) => call(userId, 'GET', `/artifacts/${cast.doc}/room?ticket=${encodeURIComponent(ticket)}`, headers, e)
  return { cast, clock, env, issue, connect, roomRequests, setRoom: (a: 'ok' | 'throw') => (roomAnswer = a) }
}

/** 券の全体と、`.` で分けた部分（中身・署名）。 */
const piecesOf = (ticket: string) => [ticket, ...ticket.split('.')].filter((p) => p.length >= 16)

describe('room tickets never reach the logs (R1)', () => {
  test('issuing, connecting, every refusal and a failing room write no part of the ticket to console', async () => {
    const s = await setup()
    const tickets: string[] = []

    // 出す → 通る（部屋が答える）。
    const good = await s.issue(s.cast.editor)
    tickets.push(good)
    expect((await s.connect(s.cast.editor, good)).status).toBe(200)

    // ほかの人の券（横取り）、WebSocket でない、Origin の違い、壊した署名、期限切れ。
    const theirs = await s.issue(s.cast.editor)
    tickets.push(theirs)
    expect((await s.connect(s.cast.viewer, theirs)).status).toBe(403)
    expect((await s.connect(s.cast.editor, theirs, {})).status).toBe(426)
    expect(
      (await s.connect(s.cast.editor, theirs, { Upgrade: 'websocket', Origin: 'https://other.example' })).status,
    ).toBe(403)
    const altered = `${theirs.slice(0, -2)}${theirs.endsWith('AA') ? 'BB' : 'AA'}`
    tickets.push(altered)
    expect((await s.connect(s.cast.editor, altered)).status).toBe(401)
    s.clock.now += 61_000
    expect((await s.connect(s.cast.editor, theirs)).status).toBe(401)
    s.clock.now = NOW

    // 部屋が失敗する（本体の onError が記録を書く道）。
    const failing = await s.issue(s.cast.editor)
    tickets.push(failing)
    s.setRoom('throw')
    expect((await s.connect(s.cast.editor, failing)).status).toBe(500)
    s.setRoom('ok')

    // 秘密・束ねが無いときの断り（警告を記録に書く道）。
    const noSecret = { ...s.env, ROOM_TICKET_SECRET: undefined } as unknown as AppEnv['Bindings']
    expect((await s.connect(s.cast.editor, good, { Upgrade: 'websocket' }, noSecret)).status).toBe(503)

    expect(written.length).toBeGreaterThan(0) // 記録を書く道を、本当に通った
    const leaks = written.flatMap((line) =>
      tickets.flatMap((t) => piecesOf(t).filter((p) => line.includes(p) || line.includes(encodeURIComponent(p)))),
    )
    expect(leaks).toEqual([])
    // 記録に URL の問い合わせ（`ticket=`）も出ない。
    expect(written.filter((line) => line.includes('ticket='))).toEqual([])
  })

  test('the request handed to the room carries no ticket: no query, no URL with it, no header holding it', async () => {
    const s = await setup()
    const ticket = await s.issue(s.cast.editor)
    expect((await s.connect(s.cast.editor, ticket)).status).toBe(200)
    expect(s.roomRequests.length).toBe(1)
    const req = s.roomRequests[0] as Request
    const seen = [req.url, ...[...req.headers.entries()].map(([k, v]) => `${k}: ${v}`)].join('\n')
    for (const p of piecesOf(ticket))
      expect({ piece: p.slice(0, 8), inRoomRequest: seen.includes(p) }).toEqual({
        piece: p.slice(0, 8),
        inRoomRequest: false,
      })
    expect(new URL(req.url).search).toBe('')
    // 部屋に渡るのは、確かめた後の値だけ（世代とクライアント番号は、それぞれのヘッダーで。TC-2）。
    expect([req.headers.get(ROOM_HEADER.generation), req.headers.get(ROOM_HEADER.clientId)]).toEqual(['3', '123456789'])
    // まとめて送ると名乗っていない画面（TY-1 の S9）は、空。
    expect(req.headers.get(ROOM_HEADER.batches)).toBe('')
    // 回数の断り（rate）を知ると名乗っていない画面（TY-2）も、空。
    expect(req.headers.get(ROOM_HEADER.knowsRate)).toBe('')
  })

  test('TY-1 S9: "batches: true" in the ticket request reaches the room as a header; any other value does not', async () => {
    const s = await setup()
    for (const [batches, header] of [
      [true, '1'],
      ['yes', ''],
      [1, ''],
    ] as const) {
      const ticket = await s.issue(s.cast.editor, { rulesVersion: 1, generation: 3, clientId: 123456789, batches })
      expect((await s.connect(s.cast.editor, ticket)).status).toBe(200)
      expect((s.roomRequests.at(-1) as Request).headers.get(ROOM_HEADER.batches)).toBe(header)
    }
  })

  test('TY-2: "knowsRate: true" in the ticket request reaches the room as a header; any other value does not', async () => {
    const s = await setup()
    for (const [knowsRate, header] of [
      [true, '1'],
      ['yes', ''],
      [1, ''],
    ] as const) {
      const ticket = await s.issue(s.cast.editor, { rulesVersion: 1, generation: 3, clientId: 123456789, knowsRate })
      expect((await s.connect(s.cast.editor, ticket)).status).toBe(200)
      expect((s.roomRequests.at(-1) as Request).headers.get(ROOM_HEADER.knowsRate)).toBe(header)
    }
  })
})
