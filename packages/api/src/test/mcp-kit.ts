// MCP の入口と道具（T1-8a2）のテストの土台。**テストだけが読み込む。本体からは読み込まない。**
//
// - OAuth の世界（oauth-kit の makeWorld: 本物の移行を当てた D1、作り物の KV、本物の OAuth の層）の上に、
//   **本物の `/mcp` の先**（mcp/server.ts の `createMcpEntrance`）をつないだ Worker を作る。OAuth の層も本物。
// - D1 の時計を差し替える（`clock.ms`）: 文の中の `julianday('now')`（出来事の時刻と、`get_events` の待ち幅が使う
//   D1 の時計。db/comments.ts の `DB_NOW_MS`）を、テストの時計の値に置き換える。本物の時間を待たずに、待ち幅を
//   確かめるため。
// - 要求ごとに新しい ExecutionContext を作る（workerd と同じ。「誰か」が混ざらないことを確かめるため）。

import type { mock as bunMock } from 'bun:test'
import { primaryDb } from '../db/client'
import { appendEvent } from '../db/comments'
import { type McpEntranceOptions, createMcpEntrance } from '../mcp/server'
import type { McpTarget } from '../oauth/provider'
import type { ToolDefinition } from '../mcp/tool'
import { unframe } from '../mcp/untrusted'
import type { ApiKeyScope } from '@app/shared'
import { makeExecutionContext, mintKey } from './api-key-kit'
import { ORIGIN, makeLimiter, makeWorld } from './oauth-kit'

type MockModule = typeof bunMock.module

export { ORIGIN }

/** D1 の束ねを包んで、`julianday('now')` をテストの時計に替える。 */
export function clockedD1(binding: D1Database, clock: { ms: number }): D1Database {
  const rewrite = (text: string) => text.replaceAll("julianday('now')", `(${clock.ms} / 86400000.0 + 2440587.5)`)
  const inner = binding as unknown as { prepare(text: string): unknown; batch(s: unknown[]): unknown }
  return { ...(binding as object), prepare: (text: string) => inner.prepare(rewrite(text)) } as unknown as D1Database
}

export interface ToolCall {
  status: number
  isError: boolean
  /** 答えの文（枠つき、または断りの JSON）。 */
  text: string
  /** 枠の中身（成功のとき）。 */
  data: Record<string, unknown> | null
  /** 断りの本文（`isError` のとき）。 */
  error: { error: string; message: string; fix?: string; status: number } | null
  raw: unknown
}

/** `/mcp` の答え（JSON か、SSE の1つ目の message）を読む。 */
export async function readRpc(res: Response): Promise<Record<string, unknown> | null> {
  const type = res.headers.get('Content-Type') ?? ''
  const text = await res.text()
  if (type.includes('text/event-stream')) {
    for (const line of text.split('\n')) {
      if (line.startsWith('data:')) return JSON.parse(line.slice(5).trim()) as Record<string, unknown>
    }
    return null
  }
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
}

export interface McpWorldOptions {
  // biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
  tools?: readonly ToolDefinition<any>[]
  /** `RL_MCP` の上限（null は束ねなし）。 */
  mcpLimit?: number | null
  /** `RL_MCP_WAIT` の上限（null は束ねなし。TC-6a）。 */
  waitLimit?: number | null
  /** `get_events` の待つ読み方の時計と間隔（TC-6a）。 */
  eventsWait?: McpEntranceOptions['eventsWait']
  /** `get_events` の「全部」の待ち幅（既定は本物の値）。 */
  settleMs?: number
  /** `PUT /mcp/upload` の先（TD-6。既定は本物の mcp/upload.ts。テストはハッシュの作りなどを差し替える）。 */
  upload?: McpTarget
}

export async function makeMcpWorld(mockModule: MockModule, options: McpWorldOptions = {}) {
  const limiter = makeLimiter(options.mcpLimit ?? undefined)
  const waitLimiter = makeLimiter(options.waitLimit ?? undefined)
  const world = await makeWorld(mockModule, {
    env: {
      RL_MCP: options.mcpLimit === null ? undefined : limiter.binding,
      RL_MCP_WAIT: options.waitLimit === null ? undefined : waitLimiter.binding,
    },
  })
  const clock = { ms: 1_800_000_000_000 }
  const clocked = clockedD1(world.d1.binding, clock)
  world.setEnv({ DB: clocked })
  /** 時計を差し替えた D1（出来事を足すときに使う。種まきにも使える）。 */
  const db = primaryDb(clocked)

  const entrance = createMcpEntrance({
    tools: options.tools,
    eventsWait: options.eventsWait,
    settleMs: options.settleMs,
  })
  const worker = world.provider.createWithOAuth({
    mcp: entrance,
    ...(options.upload ? { upload: options.upload } : {}),
  })({
    fetch: async () => new Response('the app should not answer /mcp', { status: 418 }),
  })

  let id = 0
  /** `/mcp` に JSON-RPC を1つ送る。 */
  function rpc(bearer: string | null, body: unknown, headers: Record<string, string> = {}) {
    return worker.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          // workerd は Host を付ける。bun の Request は付けないので、ここで付ける。
          Host: new URL(ORIGIN).host,
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      }) as never,
      world.env,
      makeExecutionContext().ctx,
    )
  }

  async function listTools(bearer: string) {
    const res = await rpc(bearer, { jsonrpc: '2.0', id: ++id, method: 'tools/list' })
    const body = await readRpc(res)
    return {
      status: res.status,
      tools: ((body?.result as { tools?: unknown[] } | undefined)?.tools ?? []) as {
        name: string
        title?: string
        description: string
        inputSchema: Record<string, unknown>
        annotations?: Record<string, unknown>
      }[],
      body,
    }
  }

  async function callTool(bearer: string, name: string, args: Record<string, unknown> = {}): Promise<ToolCall> {
    const res = await rpc(bearer, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
    const body = await readRpc(res)
    const result = body?.result as { content?: { type: string; text: string }[]; isError?: boolean } | undefined
    const text = result?.content?.[0]?.text ?? ''
    const isError = result?.isError === true || body?.error !== undefined
    let error: ToolCall['error'] = null
    if (isError) {
      try {
        error = JSON.parse(text) as ToolCall['error']
      } catch {
        error = null
      }
    }
    return {
      status: res.status,
      isError,
      text,
      data: isError ? null : (unframe(text) as Record<string, unknown> | null),
      error,
      raw: body,
    }
  }

  /** 本物の作り方で API キーを作る。既定は読むと書く。 */
  async function key(userId: string, scopes?: readonly ApiKeyScope[]) {
    return (await mintKey(db, { userId, scopes })).secret
  }

  /** 出来事を1つ足す（時刻は、今のテストの時計）。 */
  async function event(artifactId: string, actorUserId: string, type = 'test.happened', payload: unknown = {}) {
    await appendEvent(db, {
      artifactId,
      type,
      payload,
      actor: { actorVia: 'session', actorUserId, actorCredentialId: null, requestedBy: null },
    })
  }

  return { ...world, world, db, clock, limiter, waitLimiter, worker, entrance, rpc, listTools, callTool, key, event }
}

export type McpWorld = Awaited<ReturnType<typeof makeMcpWorld>>
