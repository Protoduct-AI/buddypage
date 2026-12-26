// MCP の入口（T1-8a2。SPEC 7.1〜7.3、6.1 の書き込み止め、9章「他人として動く」）。
// 本物の OAuth の層（T1-8a1）を通して、本物の `/mcp` の先（mcp/server.ts）を呼ぶ。
import { describe, expect, mock, test } from 'bun:test'
import { z } from 'zod'
import { seedArtifact } from '../db/seed'
import { captureConsole, makeExecutionContext } from '../test/api-key-kit'
import { ORIGIN, makeMcpWorld, readRpc } from '../test/mcp-kit'
import { SERVER_INSTRUCTIONS } from './server'
import { type ToolDefinition, defineTool, gateToolCall, ok } from './tool'
import { STAGE1_TOOLS } from './tools'
import { GET_EVENTS_DESCRIPTION } from './tools/get-events'

const instanceOrg = (w: Awaited<ReturnType<typeof makeMcpWorld>>) =>
  (w.d1.sqlite.query("SELECT id FROM orgs WHERE kind = 'instance'").get() as { id: string }).id

/** 書き換えの道具の見本（段1には書き換えの道具が無い。T1-8b の `set_sharing` が同じ入口を通る）。 */
function sampleWriteTool(calls: string[]) {
  return defineTool({
    name: 'sample_write',
    title: 'Sample write',
    description: 'A test tool that would change something.',
    kind: 'write',
    scope: 'artifacts:write',
    input: z.object({}),
    async run(_args, ctx) {
      calls.push(ctx.caller.userId)
      return ok({ done: true })
    },
  })
}

function sampleSharingTool(calls: string[]) {
  return defineTool({
    name: 'sample_sharing',
    title: 'Sample sharing',
    description: 'A test tool that needs sharing:write.',
    kind: 'write',
    scope: 'sharing:write',
    input: z.object({}),
    async run(_args, ctx) {
      calls.push(ctx.caller.userId)
      return ok({ done: true })
    },
  })
}

describe('/mcp entrance: who may call, and what reaches the tools', () => {
  test('no token: 401 with the resource metadata pointer; nothing reaches the tools', async () => {
    const w = await makeMcpWorld(mock.module)
    const res = await w.rpc(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=')
  })

  test('artifacts:read is required: a key without it cannot open a document (403 insufficient_scope at the layer)', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a', { name: 'A' })
    const doc = await seedArtifact(w.db, { orgId: instanceOrg(w), ownerId: 'u-a', title: 'Secret plan' })
    const writeOnly = await w.key('u-a', ['artifacts:write'])
    const res = await w.rpc(writeOnly, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_artifact', arguments: { id: doc } },
    })
    expect(res.status).toBe(403)
    expect(res.headers.get('WWW-Authenticate')).toContain('insufficient_scope')
    expect(await res.text()).not.toContain('Secret plan')
    // 読む範囲のあるキーでは開ける（同じ人・同じ文書）。
    const reader = await w.key('u-a', ['artifacts:read'])
    const opened = await w.callTool(reader, 'get_artifact', { id: doc })
    expect(opened.data?.title).toBe('Secret plan')
  })

  test('each call re-checks the scope inside the entrance too (a caller without artifacts:read reaching it is refused)', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a')
    const doc = await seedArtifact(w.db, { orgId: instanceOrg(w), ownerId: 'u-a', title: 'Secret plan' })
    // OAuth の層を通らずに入口を直に呼ぶ（層の守りが外れても、道具は範囲を確かめる）。
    const ctx = makeExecutionContext().ctx as ExecutionContext & { props: unknown }
    ctx.props = { via: 'api_key', userId: 'u-a', scopes: ['artifacts:write'], credentialId: 'k-1' }
    const res = await w.entrance.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Host: new URL(ORIGIN).host,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_artifact', arguments: { id: doc } },
        }),
      }),
      w.env,
      ctx,
    )
    const body = (await readRpc(res)) as { result: { isError: boolean; content: { text: string }[] } }
    expect(body.result.isError).toBe(true)
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(JSON.stringify(body)).not.toContain('Secret plan')
    // 「誰か」の無い要求（層を通っていない）は 401。
    const anonymous = await w.entrance.fetch(
      new Request(`${ORIGIN}/mcp`, { method: 'POST', headers: { Host: new URL(ORIGIN).host }, body: '{}' }),
      w.env,
      makeExecutionContext().ctx,
    )
    expect(anonymous.status).toBe(401)
  })

  test('the tools re-check the credential themselves: a key revoked after the layer let the request in gets nothing', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a', { name: 'Ann' })
    const doc = await seedArtifact(w.db, { orgId: instanceOrg(w), ownerId: 'u-a', title: 'Secret plan' })
    await w.key('u-a', ['artifacts:read'])
    const row = w.d1.sqlite.query('SELECT id FROM api_keys').get() as { id: string }
    // 層が確かめた後（「誰か」が ctx.props に入った後）で、鍵が取り消された場面を作る。
    w.d1.sqlite.run('UPDATE api_keys SET revoked_at = ?', [Date.now()])
    const call = async (name: string, args: Record<string, unknown>) => {
      const ctx = makeExecutionContext().ctx as ExecutionContext & { props: unknown }
      ctx.props = { via: 'api_key', userId: 'u-a', scopes: ['artifacts:read'], credentialId: row.id }
      const res = await w.entrance.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Host: new URL(ORIGIN).host,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        }),
        w.env,
        ctx,
      )
      const body = (await readRpc(res)) as { result: { isError?: boolean; content: { text: string }[] } }
      return body.result
    }
    for (const [name, args] of [
      ['whoami', {}],
      ['get_artifact', { id: doc }],
      ['list_versions', { id: doc }],
      ['get_events', { artifactId: doc }],
    ] as const) {
      const result = await call(name, args)
      expect(result.isError).toBe(true)
      expect(JSON.parse(result.content[0].text)).toMatchObject({ error: 'unauthorized', status: 401 })
      expect(result.content[0].text).not.toContain('Secret plan')
      expect(result.content[0].text).not.toContain('Ann')
    }
    const list = await call('list_artifacts', {})
    expect(list.content[0].text).not.toContain('Secret plan')
  })

  test('tools/list: exactly the stage-1 tools (six read-only, plus set_sharing, T1-8b) and the stage 2a doc tools (doc_read read-only; doc_create and doc_edit write, T2a-4; restore_version write, T2a-13; list_comments read-only and reply_comment write, T2a-9; ask_user write, T2a-10) and the stage 3a board tools (board_read read-only; board_create and board_edit write, T3a-4) and the slides tools (slides_read read-only; slides_create and slides_edit write, TL-3) and the sheet tools (sheet_read read-only; sheet_create and sheet_edit write, TS-3) and upload_image (write, T2b-2) and upload_file (write, TD-6) and find_people (read-only, T2b-7) and set_star (write, SPEC_projects T1) and the page tools (page_read read-only; page_create and page_edit write, TP-3); no vendor names in names, titles or descriptions', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a')
    const listed = await w.listTools(await w.key('u-a'))
    expect(listed.status).toBe(200)
    expect(listed.tools.map((t) => t.name)).toEqual([
      'whoami',
      'get_guide',
      'list_artifacts',
      'get_artifact',
      'list_versions',
      'get_events',
      'set_sharing',
      'doc_create',
      'doc_read',
      'doc_edit',
      'upload_image',
      'upload_file',
      'restore_version',
      'board_create',
      'board_read',
      'board_edit',
      'slides_create',
      'slides_read',
      'slides_edit',
      'sheet_create',
      'sheet_read',
      'sheet_edit',
      'page_create',
      'page_read',
      'page_edit',
      'list_comments',
      'reply_comment',
      'ask_user',
      'find_people',
      'set_star',
    ])
    for (const tool of listed.tools) {
      const write = [
        'set_sharing',
        'doc_create',
        'doc_edit',
        'upload_image',
        'upload_file',
        'upload_file',
        'restore_version',
        'board_create',
        'board_edit',
        'slides_create',
        'slides_edit',
        'sheet_create',
        'sheet_edit',
        'page_create',
        'page_edit',
        'reply_comment',
        'ask_user',
        'set_star',
      ].includes(tool.name)
      expect(tool.annotations).toMatchObject({ readOnlyHint: !write, destructiveHint: false })
      expect(`${tool.name} ${tool.title} ${tool.description}`).not.toMatch(/anthropic|claude/i)
    }
    expect(SERVER_INSTRUCTIONS).not.toMatch(/anthropic|claude/i)
    expect(STAGE1_TOOLS.filter((t) => t.kind !== 'read').map((t) => t.name)).toEqual([
      'set_sharing',
      'doc_create',
      'doc_edit',
      'upload_image',
      'upload_file',
      'restore_version',
      'board_create',
      'board_edit',
      'slides_create',
      'slides_edit',
      'sheet_create',
      'sheet_edit',
      'page_create',
      'page_edit',
      'reply_comment',
      'ask_user',
      'set_star',
      'project_create',
      'move_artifact',
    ])
  })

  test('PROJECTS_MODE (T6, SPEC_oss_release v01 ch. 7): the three project tools are listed only when it is "on" (projectsMode); when hidden, calling one answers projects_off', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a')
    const key = await w.key('u-a')
    const project = ['list_projects', 'project_create', 'move_artifact']
    for (const mode of [undefined, 'off', 'yes', 'true']) {
      w.setEnv({ PROJECTS_MODE: mode })
      const listed = await w.listTools(key)
      expect(listed.tools.length, String(mode)).toBe(30)
      expect(listed.tools.map((t) => t.name).filter((n) => project.includes(n))).toEqual([])
      const called = await w.callTool(key, 'list_projects', { orgId: 'whatever' })
      expect(called.isError).toBe(true)
      expect(called.error).toMatchObject({ error: 'projects_off', status: 404 })
    }
    w.setEnv({ PROJECTS_MODE: 'on' })
    const listed = await w.listTools(key)
    expect(listed.tools.length).toBe(33)
    expect(listed.tools.slice(-3).map((t) => t.name)).toEqual(project)
    for (const tool of listed.tools.filter((t) => project.includes(t.name))) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: tool.name === 'list_projects', destructiveHint: false })
      expect(`${tool.name} ${tool.title} ${tool.description}`).not.toMatch(/anthropic|claude/i)
    }
  })

  test('get_events description states every constraint the SPEC asks for', () => {
    const d = GET_EVENTS_DESCRIPTION
    expect(d).toContain('2 seconds') // 全部の読みは約2秒遅れる
    expect(d).toContain('exactly as you received it') // 印は next をそのまま
    expect(d).toContain('never build or change a cursor yourself')
    expect(d).toContain('do not appear in (B) later, even if the item is shared with you afterwards')
    expect(d).toContain('read it with (A)')
    expect(d).toContain('Sending the same cursor again returns the same events')
    expect(d).toContain('1 to 500, default 100')
  })

  test('two people calling at the same time each get only their own identity and their own documents', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a', { name: 'Ann' })
    await w.person('u-b', { name: 'Ben' })
    const org = instanceOrg(w)
    const docA = await seedArtifact(w.db, { orgId: org, ownerId: 'u-a', title: 'only for Ann' })
    const docB = await seedArtifact(w.db, { orgId: org, ownerId: 'u-b', title: 'only for Ben' })
    const a = await w.connect({ userId: 'u-a' })
    const b = await w.key('u-b')
    const plan = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? 'a' : 'b'))
    const results = await Promise.all(
      plan.flatMap((who) => {
        const token = who === 'a' ? a.access_token : b
        return [
          w.callTool(token, 'whoami').then((r) => ({ who, tool: 'whoami', r })),
          w.callTool(token, 'list_artifacts').then((r) => ({ who, tool: 'list', r })),
          w.callTool(token, 'get_artifact', { id: who === 'a' ? docB : docA }).then((r) => ({ who, tool: 'other', r })),
        ]
      }),
    )
    for (const { who, tool, r } of results) {
      const me = who === 'a' ? 'u-a' : 'u-b'
      if (tool === 'whoami') expect((r.data?.user as { id: string } | undefined)?.id).toBe(me)
      if (tool === 'list') {
        expect(((r.data?.items ?? []) as { id: string }[]).map((x) => x.id)).toEqual([who === 'a' ? docA : docB])
      }
      // 相手の文書は、相手の権限で開いてしまわない。
      if (tool === 'other') expect(r.error).toMatchObject({ error: 'not_found', status: 404 })
    }
  })

  test('RL_MCP: per person, over the limit is 429 with Retry-After; an unbound limiter refuses (503)', async () => {
    const w = await makeMcpWorld(mock.module, { mcpLimit: 3 })
    await w.person('u-a')
    await w.person('u-b')
    const ka = await w.key('u-a')
    const kb = await w.key('u-b')
    for (let i = 0; i < 3; i++) expect((await w.callTool(ka, 'whoami')).isError).toBe(false)
    const over = await w.rpc(ka, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'whoami' } })
    expect(over.status).toBe(429)
    expect(over.headers.get('Retry-After')).toBe('60')
    expect(await over.json()).toMatchObject({ error: 'too_many_requests' })
    expect((await w.callTool(kb, 'whoami')).isError).toBe(false)

    const unbound = await makeMcpWorld(mock.module, { mcpLimit: null })
    await unbound.person('u-c')
    const res = await unbound.rpc(await unbound.key('u-c'), { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: 'rate_limit_unavailable' })
  })

  test('Host must be the PUBLIC_ORIGIN host; a browser Origin from another site is refused before any tool runs', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a')
    const k = await w.key('u-a')
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    expect((await w.rpc(k, list, { Host: 'evil.example' })).status).toBe(403)
    const foreign = await w.rpc(
      k,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'whoami' } },
      {
        Origin: 'https://evil.example',
      },
    )
    expect(foreign.status).toBe(403)
    expect(await foreign.text()).not.toContain('u-a')
    expect((await w.rpc(k, list, { Origin: ORIGIN })).status).toBe(200)
  })

  test('a failing database never turns into an answer with data: the tool says "unavailable"', async () => {
    const w = await makeMcpWorld(mock.module)
    await w.person('u-a')
    const k = await w.key('u-a')
    await seedArtifact(w.db, { orgId: instanceOrg(w), ownerId: 'u-a', title: 'mine' })
    const logs = captureConsole()
    try {
      // 一覧の文（ピン留めの列を持つのは、この文だけ）を失敗させる。キーの確かめ（OAuth の層）は通る。
      w.d1.failWhen((sql) => sql.includes('"pins"'))
      const r = await w.callTool(k, 'list_artifacts')
      expect(r.error).toMatchObject({ error: 'unavailable', status: 503 })
      expect(r.text).not.toContain('mine')
    } finally {
      w.d1.heal()
      logs.restore()
    }
    expect(logs.lines.join('\n')).not.toContain(k)
  })
})

describe('write-freeze gate for tools that change things (SPEC 6.1; used by set_sharing in T1-8b)', () => {
  test('gateToolCall: a write tool is refused while frozen; a read tool is not', () => {
    const caller = {
      via: 'api_key',
      userId: 'u',
      scopes: ['artifacts:read', 'artifacts:write'],
      credentialId: 'k',
    } as const
    const frozen = { WRITE_FREEZE: '1' } as never
    const open = { WRITE_FREEZE: '0' } as never
    expect(gateToolCall({ kind: 'write', scope: 'artifacts:write' }, { caller, env: frozen })).toMatchObject({
      ok: false,
      status: 503,
      body: { error: 'maintenance' },
    })
    expect(gateToolCall({ kind: 'read', scope: 'artifacts:read' }, { caller, env: frozen })).toBeNull()
    expect(gateToolCall({ kind: 'write', scope: 'artifacts:write' }, { caller, env: open })).toBeNull()
  })

  test('through /mcp: while WRITE_FREEZE=1 the write tool does not run (503 maintenance), reads still work; after, it runs', async () => {
    const calls: string[] = []
    // biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
    const tools: ToolDefinition<any>[] = [...STAGE1_TOOLS, sampleWriteTool(calls)]
    const w = await makeMcpWorld(mock.module, { tools })
    await w.person('u-a')
    const k = await w.key('u-a')
    w.setEnv({ WRITE_FREEZE: '1' })
    const refused = await w.callTool(k, 'sample_write')
    expect(refused.error).toMatchObject({ error: 'maintenance', status: 503 })
    expect(calls).toEqual([])
    expect((await w.callTool(k, 'list_artifacts')).isError).toBe(false)
    w.setEnv({ WRITE_FREEZE: '0' })
    expect((await w.callTool(k, 'sample_write')).data).toEqual({ done: true })
    expect(calls).toEqual(['u-a'])
  })

  test('each call checks the scope the tool needs: sharing:write is refused without it, and runs with it', async () => {
    const calls: string[] = []
    // biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
    const tools: ToolDefinition<any>[] = [...STAGE1_TOOLS, sampleSharingTool(calls)]
    const w = await makeMcpWorld(mock.module, { tools })
    await w.person('u-a')
    const without = await w.callTool(await w.key('u-a', ['artifacts:read', 'artifacts:write']), 'sample_sharing')
    expect(without.error).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(calls).toEqual([])
    const withIt = await w.callTool(await w.key('u-a', ['artifacts:read', 'sharing:write']), 'sample_sharing')
    expect(withIt.data).toEqual({ done: true })
    expect(calls).toEqual(['u-a'])
  })
})
